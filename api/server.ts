import "dotenv/config";
import bcrypt from "bcryptjs";
import cors from "cors";
import express from "express";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as webpush from "web-push";
import multer from "multer";
import { PrismaClientKnownRequestError } from "@prisma/client/runtime/library.js";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "./lib/prisma.js";
import { cached, purgeCache, PUBLIC_CACHE_CONTROL } from "./lib/cache.js";
import { apiCompression } from "./lib/compress.js";
import { checkIpCooldown, restrictStaffOrderView, staffCanAccessOrderItems } from "./middleware/security.js";
import { rateLimit } from "./lib/rate-limit.js";
import { makeSessionToken, readSessionToken, requireAuth, requireRole, requireStaffArea, setSessionCookie, clearSessionCookie, SESSION_COOKIE, SESSION_MAX_AGE_MS } from "./middleware/auth.js";
import { decrypt, encrypt } from "./lib/crypto.js";
import { decryptTrackingSecret, encryptTrackingSecret, maskTrackingSecret } from "./lib/tracking-crypto.js";
import { tiktokEventProperties } from "./lib/tiktok-content.js";
import { normalizeOrderSource, orderSourceColumns, orderSourceFromStored, type OrderSourceCapture } from "./order-source";
import { orderNameSearchTokens, orderPhoneLastFourToken, orderSearchTokens } from "./order-search";
import { uploadImage, deleteImage, getLocalProductsDirectory, imageContentType, isPersistentLocalStoragePath, listImages } from "./lib/storage.js";
import { baseSkuForParts, generateVariationsForProduct, makeUniqueSku, replaceProductVariations } from "./lib/product-variations.js";
import { resendStoredEmail, sendEmailVerification, sendNewOrderToOwner, sendOrderConfirmation, sendOrderStatusEmail, sendPasswordReset, sendTestMail } from "./lib/mailer.js";
import { backupMaintenanceMiddleware, recoverStaleBackupJobs, registerBackupRoutes } from "./lib/backup-routes.js";

const app = express();
function withOrderSource<T extends { shippingDetails: unknown; source?: string | null; medium?: string | null; campaign?: string | null; adContent?: string | null; placement?: string | null; clickIdType?: string | null }>(order: T) {
  const details = order.shippingDetails && typeof order.shippingDetails === "object" ? order.shippingDetails as Record<string, unknown> : {};
  const source = orderSourceFromStored(order, details._source);
  return source ? { ...order, shippingDetails: { ...details, _source: source } } : order;
}
function visibleOrderWhere(user?: { role?: string; allowedCategories?: unknown }): Prisma.OrderWhereInput {
  const ids = user?.role === "STAFF" && Array.isArray(user.allowedCategories) ? user.allowedCategories.filter((id): id is string => typeof id === "string") : [];
  return ids.length ? { orderCategories: { some: { categoryId: { in: ids } } } } : {};
}
const slugFromName = (value: string) =>
  value.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/(^-|-$)/g, "");
async function uniqueProductSlug(value: string, exceptId?: string) {
  const base = slugFromName(value) || `product-${Date.now()}`;
  let candidate = base;
  let suffix = 2;
  while (await prisma.product.findFirst({ where: { slug: candidate, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } })) {
    candidate = `${base}-${suffix++}`;
  }
  return candidate;
}
app.set("trust proxy", 1);
const allowedOrigins = (process.env.FRONTEND_URL ?? "http://localhost:3000")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use(
  cors({
    origin(origin, cb) {
      // Same-origin requests (no Origin header) are always allowed.
      if (!origin) return cb(null, true);
      const allowed =
        allowedOrigins.includes(origin) ||
        /^https?:\/\/(www\.)?gadgetlagbe\.online$/i.test(origin) ||
        (process.env.NODE_ENV !== "production" && /^https?:\/\/localhost(:\d+)?$/i.test(origin));
      cb(null, allowed);
    },
    credentials: true,
  })
);
// SameSite=Lax cookies do not cover every same-site sibling-subdomain case.
// For cookie-authenticated mutations, require an explicit trusted Origin; CORS
// alone only controls response access and does not stop a forged request.
app.use((req, res, next) => {
  if (!req.path.startsWith("/api/") || !["POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return next();
  const hasSessionCookie = (req.headers.cookie ?? "").split(";").some(part => part.trim().startsWith(`${SESSION_COOKIE}=`));
  if (!hasSessionCookie) return next();
  const origin = req.get("origin");
  if (!origin) return res.status(403).json({ error: "A trusted request origin is required." });
  const requestOrigin = `${req.secure ? "https" : "http"}://${req.get("host")}`;
  const trusted = origin === requestOrigin
    || allowedOrigins.includes(origin)
    || /^https?:\/\/(www\.)?gadgetlagbe\.online$/i.test(origin)
    || (process.env.NODE_ENV !== "production" && /^https?:\/\/localhost(?::\d+)?$/i.test(origin));
  if (!trusted) return res.status(403).json({ error: "Request origin is not trusted." });
  next();
});
// Backup maintenance write-block: while a full backup runs, every mutating
// request (admin API, checkout, payment/courier webhooks, uploads,
// tracking events) is rejected with a retryable 503, and in-flight writes
// are lease-tracked so the backup can drain them before exporting.
app.use((req, res, next) => { void backupMaintenanceMiddleware(req, res, next); });
app.use(express.json({ limit: "1mb", verify: (req, _res, buf) => { (req as unknown as { rawBody?: Buffer }).rawBody = buf; } }));
app.use((req, res, next) => {
  if (req.path.startsWith("/api/")) {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0");
    res.set("Pragma", "no-cache");
    res.set("Expires", "0");
  }
  next();
});
// Any successful admin mutation may change products, categories or store
// config, so drop the read cache instead of tracking every write by hand.
app.use("/api/admin", (req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.on("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300) purgeCache();
    });
  }
  next();
});

// Public, non-user-specific reads may be cached by browsers and the CDN. The
// default no-store headers set above are cleared for these responses only.
function applyPublicCache(res: express.Response): void {
  res.set("Cache-Control", PUBLIC_CACHE_CONTROL);
  res.removeHeader("Pragma");
  res.removeHeader("Expires");
}

app.use(apiCompression());

function redactActivityValue(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object" && "toJSON" in value && typeof (value as { toJSON?: unknown }).toJSON === "function") return redactActivityValue((value as { toJSON: () => unknown }).toJSON());
  if (Array.isArray(value)) return value.map(redactActivityValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, entry]) => [
    key,
    /password|secret|token|api.?key|private.?key|access.?key/i.test(key) ? "[REDACTED]" : redactActivityValue(entry),
  ]));
}

async function recordActivity(req: import("express").Request, action: string, entityType: string, entityId?: string, before?: unknown, after?: unknown) {
  if (!req.user) return;
  const record: Prisma.ActivityLogUncheckedCreateInput = {
    id: randomUUID(), actorId: req.user.id, actorName: req.user.name, actorEmail: req.user.email,
    action, entityType, entityId: entityId ?? null,
    ...(before !== undefined && before !== null ? { before: redactActivityValue(before) as Prisma.InputJsonValue } : {}),
    ...(after !== undefined && after !== null ? { after: redactActivityValue(after) as Prisma.InputJsonValue } : {}),
  };
  await prisma.activityLog.create({ data: record });
}

const legacyUploadsDirectory = process.env.UPLOADS_DIR ?? "public/uploads";
app.use("/uploads/products", async (req, res, next) => {
  try {
    const directory = await getLocalProductsDirectory();
    const staticOptions = {
      maxAge: "30d" as const,
      fallthrough: true,
      index: false,
      setHeaders(response: express.Response, filePath: string) {
        const contentType = imageContentType(filePath);
        if (contentType) response.setHeader("Content-Type", contentType);
        response.setHeader("X-Content-Type-Options", "nosniff");
      },
    };
    express.static(directory, staticOptions)(req, res, (error) => {
      if (error) return next(error);
      express.static(`${legacyUploadsDirectory}/products`, staticOptions)(req, res, next);
    });
  } catch (error) {
    next(error);
  }
});
app.use("/uploads", express.static(legacyUploadsDirectory, { maxAge: "30d", fallthrough: true, index: false }));
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    /^image\//.test(file.mimetype)
      ? cb(null, true)
      : cb(new Error("Only image files are allowed")),
});

const onboardingSchema = z.object({
  setupToken: z.string().min(32).max(512),
  storeName: z.string().trim().min(2).max(100),
  adminName: z.string().trim().min(2).max(100),
  adminEmail: z.string().email(),
  password: z.string().min(8).max(128),
  themeSettings: z.object({
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    secondaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    font: z.string().min(1).max(100),
  }),
});

const defaultFeatureFlags = { reviews: true, wishlist: true, coupons: true, cod: true, addToCart: true, checkoutEmail: false, bottomNav: true, treatFacebookTrafficAsPaid: false, attributeSelection: "card" as "card" | "checkout" };

const defaultCheckoutForm = {
  name: { enabled: true, required: true, label: "নাম", placeholder: "আপনার নাম লিখুন", width: "full" as "half" | "full" },
  phone: { enabled: true, required: true, label: "মোবাইল নাম্বার দিন", placeholder: "মোবাইল নাম্বার দিন", width: "full" as "half" | "full" },
  email: { enabled: false, required: false, label: "ইমেইল (ঐচ্ছিক)", placeholder: "you@example.com", width: "full" as "half" | "full" },
  address: { enabled: true, required: true, label: "সম্পূর্ণ ঠিকানা", placeholder: "সম্পূর্ণ ঠিকানা", width: "full" as "half" | "full" },
  district: { enabled: true, required: true, label: "জেলা", placeholder: "জেলার নাম", width: "full" as "half" | "full" },
  division: { enabled: true, required: true, label: "বিভাগ", placeholder: "বিভাগের নাম", width: "full" as "half" | "full" },
};
const gatewayBase = {
  enabled: z.boolean(),
  mode: z.enum(["sandbox", "live"]).optional(),
  callbackUrl: z.string().url().optional(),
};

const paymentSettingsSchema = z.object({
  bkash: z.object({
    ...gatewayBase,
    appKey: z.string().optional(),
    appSecret: z.string().optional(),
    username: z.string().optional(),
    password: z.string().optional(),
  }).optional(),
  nagad: z.object({
    ...gatewayBase,
    merchantId: z.string().optional(),
    merchantNumber: z.string().optional(),
    privateKey: z.string().optional(),
  }).optional(),
  sslcommerz: z.object({
    ...gatewayBase,
    storeId: z.string().optional(),
    storePassword: z.string().optional(),
    sandbox: z.boolean().optional(),
  }).optional(),
});
type PaymentSettings = z.infer<typeof paymentSettingsSchema>;

// Gateways that have a real payment flow (init + callback + verification)
// implemented. Anything not listed here is hidden from checkout even if it is
// enabled in the admin payment settings, so customers can never pick a method
// that would silently leave the order unpaid.
const ACTIVE_PAYMENT_GATEWAYS = new Set<string>([]);

const DEFAULT_SHIPPING_CENTS = 8000;

export type ShippingZone = { name?: string; charge?: number; districts?: string[] };
export type ShippingOption = { id?: string; name?: string; charge?: number };
export type ShippingConfig = { defaultCharge?: number; freeAbove?: number | null; zones?: ShippingZone[]; options?: ShippingOption[] };

/** Resolve the shipping charge (in poisha/cents) from the admin zone config. */
export function computeShippingCents(subtotalCents: number, config: unknown, details: Record<string, unknown>): number {
  if (subtotalCents <= 0) return 0;
  const cfg = (config ?? {}) as ShippingConfig;
  const freeAbove = cfg.freeAbove;
  if (typeof freeAbove === "number" && freeAbove > 0 && subtotalCents >= Math.round(freeAbove * 100)) return 0;
  const district = String(details.district ?? "").trim().toLowerCase();
  const division = String(details.division ?? "").trim().toLowerCase();
  const zones = Array.isArray(cfg.zones) ? cfg.zones : [];
  const match = zones.find(
    (zone) =>
      Array.isArray(zone?.districts) &&
      zone.districts.some((entry) => {
        const target = String(entry ?? "").trim().toLowerCase();
        return target !== "" && (target === district || target === division);
      }),
  );
  const chargeTaka = match?.charge ?? cfg.defaultCharge;
  if (typeof chargeTaka === "number" && Number.isFinite(chargeTaka) && chargeTaka >= 0) return Math.round(chargeTaka * 100);
  return DEFAULT_SHIPPING_CENTS;
}

const attributeValueSchema = z.object({
  id: z.string().min(1),
  value: z.string().trim().min(1),
  colorSwatch: z.string().nullable().optional(),
  image: z.string().nullable().optional(),
});

const attributeSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  values: z.array(attributeValueSchema).min(1),
});

const variationSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1),
  sku: z.string().nullable().optional(),
  price: z.number().nonnegative(),
  salePrice: z.number().nonnegative().nullable().optional(),
  stock: z.number().int().nonnegative(),
  manageStock: z.boolean().optional(),
  weight: z.number().nonnegative().nullable().optional(),
  image: z.string().nullable().optional(),
  gallery: z.array(z.string()).nullable().optional(),
  description: z.string().nullable().optional(),
  status: z.enum(["active", "disabled"]).optional(),
  isDefault: z.boolean().optional(),
  attributes: z.array(z.object({ attributeId: z.string().min(1), valueId: z.string().min(1) })).min(1),
});

app.get("/health", (_req, res) => res.json({ ok: true }));

// Readiness probe: verifies the DB dependency so monitors can distinguish a
// live process from a store that cannot actually serve requests.
app.get("/ready", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.json({ ok: true, db: "up" });
  } catch {
    res.status(503).json({ ok: false, db: "down" });
  }
});

app.get("/api/store/status", async (_req, res) => {
  const payload = await cached("store:status", 30_000, async () => {
    const config = await prisma.storeConfig.findUnique({
      where: { id: "store-config-singleton" },
      select: {
        isOnboarded: true,
        storeName: true,
        logoUrl: true,
        themeSettings: true,
        chatConfig: true,
        marketingPixels: true,
        featureFlags: true,
        homePageConfig: true,
        heroBannerConfig: true,
        navigationConfig: true,
      },
    });
    const configOut = config ? { ...config, featureFlags: { ...defaultFeatureFlags, ...((config.featureFlags as Record<string, boolean> | null) ?? {}) } } : config;
    return { onboarded: Boolean(config?.isOnboarded), config: configOut };
  });
  applyPublicCache(res);
  res.json(payload);
});

const trackingStatus = z.enum(["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"]);
const getTrackingSettings = async () => {
  const existing = await prisma.trackingSetting.findUnique({ where: { id: 1 } });
  return existing ?? prisma.trackingSetting.create({ data: { id: 1 } });
};
const maskSecretInput = (value: string | undefined) => !value || value.includes("••••") ? undefined : value.trim();

app.get("/api/settings/tracking/public", async (_req, res) => {
  const s = await getTrackingSettings();
  res.setHeader("Cache-Control", "no-store");
  res.json({
    googleSiteVerification: s.googleSiteVerification,
    fbDomainVerification: s.fbDomainVerification,
    gtmEnabled: s.gtmEnabled,
    gtmHeaderScript: s.gtmHeaderScript,
    gtmDataLayerEnabled: s.gtmDataLayerEnabled,
    advancedGtmEnabled: s.advancedGtmEnabled,
    advancedGtmHeaderScript: s.advancedGtmHeaderScript,
    advancedGtmScriptUrl: s.advancedGtmScriptUrl,
    advancedGtmQueryParam: s.advancedGtmQueryParam,
    advancedGtmBodyScript: s.advancedGtmBodyScript,
    gaEnabled: s.gaEnabled,
    gaMeasurementId: s.gaMeasurementId,
    gaFirePurchaseFromAdmin: s.gaFirePurchaseFromAdmin,
    metaEnabled: s.metaEnabled,
    metaPixelId: s.metaPixelId,
    metaFireBrowserEvents: s.metaFireBrowserEvents,
    metaSendServerEvents: s.metaSendServerEvents,
    metaFirePurchaseFromAdmin: s.metaFirePurchaseFromAdmin,
    tiktokEnabled: s.tiktokEnabled,
    tiktokPixelId: s.tiktokPixelId,
    tiktokFireBrowserEvents: s.tiktokFireBrowserEvents,
    tiktokFirePurchaseFromAdmin: s.tiktokFirePurchaseFromAdmin,
    tiktokPurchaseStatuses: s.tiktokPurchaseStatuses,
    tiktokSendServerEvents: s.tiktokSendServerEvents,
    clarityEnabled: s.clarityEnabled,
    clarityProjectId: s.clarityProjectId,
  });
});

app.get("/api/admin/settings/tracking", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  const s = await getTrackingSettings();
  res.json({ ...s, orderStatusOptions: trackingStatus.options, metaAccessToken: maskTrackingSecret(s.metaAccessTokenEncrypted), tiktokAccessToken: maskTrackingSecret(s.tiktokAccessTokenEncrypted), gaApiSecret: maskTrackingSecret(s.gaApiSecretEncrypted), metaAccessTokenEncrypted: undefined, tiktokAccessTokenEncrypted: undefined, gaApiSecretEncrypted: undefined });
});

app.get("/api/admin/settings/tracking/reveal/:field", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const field = String(req.params.field);
  const columns: Record<string, string> = { metaAccessToken: "metaAccessTokenEncrypted", tiktokAccessToken: "tiktokAccessTokenEncrypted", gaApiSecret: "gaApiSecretEncrypted" };
  const column = columns[field];
  if (!column) return res.status(404).json({ error: "Secret field not found" });
  const setting = await getTrackingSettings();
  const value = decryptTrackingSecret((setting as unknown as Record<string, string | null>)[column]);
  if (!value) return res.status(404).json({ error: "No saved secret" });
  res.set("Cache-Control", "no-store").json({ value });
});

app.put("/api/admin/settings/tracking", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const schema = z.object({
    googleSiteVerification: z.string().max(500).nullable().optional(), fbDomainVerification: z.string().max(500).nullable().optional(),
    gtmEnabled: z.boolean().optional(), gtmHeaderScript: z.string().max(100000).nullable().optional(), gtmDataLayerEnabled: z.boolean().optional(),
    advancedGtmEnabled: z.boolean().optional(), advancedGtmHeaderScript: z.string().max(100000).nullable().optional(), advancedGtmScriptUrl: z.string().max(4000).refine(v => !v || /^https:\/\//i.test(v)).nullable().optional(), advancedGtmQueryParam: z.string().max(500).nullable().optional(), advancedGtmBodyScript: z.string().max(100000).nullable().optional(),
    gaEnabled: z.boolean().optional(), gaMeasurementId: z.string().max(100).refine(v => !v || /^G-[A-Z0-9]+$/i.test(v)).nullable().optional(), gaFirePurchaseFromAdmin: z.boolean().optional(), gaPurchaseStatuses: z.array(trackingStatus).max(7).optional(), gaApiSecret: z.string().max(1000).optional(),
    metaEnabled: z.boolean().optional(), metaPixelId: z.string().max(100).refine(v => !v || /^\d{5,20}$/.test(v)).nullable().optional(), metaAccessToken: z.string().max(4000).optional(), metaTestEventCode: z.string().max(100).nullable().optional(), metaSendServerEvents: z.boolean().optional(), metaFireBrowserEvents: z.boolean().optional(), metaFirePurchaseFromAdmin: z.boolean().optional(), metaPurchaseStatuses: z.array(trackingStatus).max(7).optional(),
    tiktokEnabled: z.boolean().optional(), tiktokPixelId: z.string().max(100).refine(v => !v || /^[A-Z0-9]{5,30}$/i.test(v)).nullable().optional(), tiktokAccessToken: z.string().max(4000).optional(), tiktokTestEventCode: z.string().max(100).nullable().optional(), tiktokSendServerEvents: z.boolean().optional(), tiktokFireBrowserEvents: z.boolean().optional(), tiktokFirePurchaseFromAdmin: z.boolean().optional(), tiktokPurchaseStatuses: z.array(trackingStatus).max(7).optional(),
    clarityEnabled: z.boolean().optional(), clarityProjectId: z.string().max(100).refine(v => !v || /^[A-Z0-9]{4,32}$/i.test(v)).nullable().optional(),
  }).strict().safeParse(req.body);
  if (!schema.success) return res.status(400).json({ error: "Invalid tracking settings", details: schema.error.flatten() });
  const before = await getTrackingSettings();
  const { metaAccessToken, gaApiSecret, tiktokAccessToken, ...data } = schema.data;
  const updateData: Record<string, unknown> = { ...data };
  const metaToken = maskSecretInput(metaAccessToken), gaSecret = maskSecretInput(gaApiSecret), tiktokToken = maskSecretInput(tiktokAccessToken);
  if (metaToken) updateData.metaAccessTokenEncrypted = encryptTrackingSecret(metaToken);
  if (gaSecret) updateData.gaApiSecretEncrypted = encryptTrackingSecret(gaSecret);
  if (tiktokToken) updateData.tiktokAccessTokenEncrypted = encryptTrackingSecret(tiktokToken);
  const saved = await prisma.trackingSetting.upsert({ where: { id: 1 }, create: { id: 1, ...updateData } as Prisma.TrackingSettingUncheckedCreateInput, update: updateData });
  await recordActivity(req, "UPDATE_SETTINGS", "Tracking", "1", before, saved);
  res.json({ ...saved, orderStatusOptions: trackingStatus.options, metaAccessToken: maskTrackingSecret(saved.metaAccessTokenEncrypted), tiktokAccessToken: maskTrackingSecret(saved.tiktokAccessTokenEncrypted), gaApiSecret: maskTrackingSecret(saved.gaApiSecretEncrypted), metaAccessTokenEncrypted: undefined, tiktokAccessTokenEncrypted: undefined, gaApiSecretEncrypted: undefined });
});

app.get("/api/store/checkout-options", async (_req, res) => {
  const payload = await cached("store:checkout-options", 60_000, async () => {
    const config = await prisma.storeConfig.findUnique({
      where: { id: "store-config-singleton" },
      select: { featureFlags: true, paymentConfig: true, checkoutForm: true, shippingConfig: true },
    });
    const flags = { ...defaultFeatureFlags, ...((config?.featureFlags as Record<string, boolean> | null) ?? {}) };
    const encrypted = config?.paymentConfig as { encrypted?: string } | null;
    const payments = encrypted?.encrypted ? (decrypt<PaymentSettings>(encrypted.encrypted) ?? {}) : {};
    const methods = [
      ...(flags.cod ? [{ id: "COD", label: "Cash on delivery" }] : []),
      ...(payments.bkash?.enabled && ACTIVE_PAYMENT_GATEWAYS.has("bKash") ? [{ id: "bKash", label: "bKash" }] : []),
      ...(payments.nagad?.enabled && ACTIVE_PAYMENT_GATEWAYS.has("Nagad") ? [{ id: "Nagad", label: "Nagad" }] : []),
      ...(payments.sslcommerz?.enabled && ACTIVE_PAYMENT_GATEWAYS.has("SSLCommerz") ? [{ id: "SSLCommerz", label: "Card / Mobile Banking" }] : []),
    ];
    const saved = (config?.checkoutForm as Record<string, Record<string, unknown>> | null) ?? {};
    const form = Object.fromEntries(
      Object.keys(defaultCheckoutForm).map((key) => [key, { ...defaultCheckoutForm[key as keyof typeof defaultCheckoutForm], ...(saved[key] ?? {}) }]),
    );
    const emailEnabled = Boolean((form as Record<string, { enabled?: boolean }>).email?.enabled);
    const shippingConfig = (config?.shippingConfig ?? null) as ShippingConfig | null;
    return { methods, codEnabled: flags.cod, requiresEmail: flags.checkoutEmail === true || emailEnabled, form, shippingConfig, attributeSelection: flags.attributeSelection === "checkout" ? "checkout" : "card" };
  });
  applyPublicCache(res);
  res.json(payload);
});

app.get("/api/categories", async (_req, res) => {
  const categories = await cached("categories:all", 60_000, () =>
    prisma.category.findMany({
      include: { _count: { select: { products: { where: { isActive: true, deletedAt: null } }, productLinks: { where: { product: { isActive: true, deletedAt: null } } } } } },
      orderBy: { name: "asc" },
    }),
  );
  applyPublicCache(res);
  res.json(categories.map(({ _count, ...category }) => ({ ...category, _count: { ..._count, products: _count.productLinks } })));
});

const PRODUCT_LIST_DEFAULT_PAGE_SIZE = 24;
const PRODUCT_LIST_MAX_PAGE_SIZE = 100;

async function queryProductList(where: Prisma.ProductWhereInput, page?: number, pageSize?: number) {
  const select = {
    id: true,
    slug: true,
    name: true,
    price: true,
    salePrice: true,
    stock: true,
    manageStock: true,
    productType: true,
    sku: true,
    description: true,
    images: true,
    categoryId: true,
    categoryLinks: { select: { categoryId: true } },
    defaultVariationId: true,
    imagesDetails: { orderBy: { sortOrder: "asc" as const } },
    attributes: { select: { id: true, name: true, values: { select: { id: true, value: true } } } },
    variations: {
      select: {
        id: true,
        name: true,
        sku: true,
        price: true,
        salePrice: true,
        stock: true,
        manageStock: true,
        image: true,
        attributes: {
          select: { attributeId: true, valueId: true, value: { select: { value: true } } },
        },
      },
      where: { status: "active" },
      orderBy: { createdAt: "asc" as const },
    },
    category: { select: { name: true, slug: true } },
    _count: { select: { reviews: { where: { isApproved: true } } } },
  };

  if (page === undefined || pageSize === undefined) {
    const items = await prisma.product.findMany({ where, select, orderBy: { createdAt: "desc" } });
    return { paginated: false as const, items };
  }

  const [total, items] = await prisma.$transaction([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      select,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
  ]);
  return { paginated: true as const, items, total, page, pageSize };
}

app.get("/api/products", async (req, res) => {
  const category = typeof req.query.category === "string" ? req.query.category : undefined;

  const wantsPagination =
    req.query.page !== undefined || req.query.limit !== undefined || req.query.pageSize !== undefined;

  const limitRaw = Number(req.query.limit ?? req.query.pageSize);
  const pageRaw = Number(req.query.page);
  const pageSize = Math.min(
    Math.max(Number.isFinite(limitRaw) && limitRaw > 0 ? Math.trunc(limitRaw) : PRODUCT_LIST_DEFAULT_PAGE_SIZE, 1),
    PRODUCT_LIST_MAX_PAGE_SIZE,
  );
  const page = Math.max(Number.isFinite(pageRaw) && pageRaw > 0 ? Math.trunc(pageRaw) : 1, 1);

  const cacheKey = `products:${category ?? "all"}:${wantsPagination ? `${page}:${pageSize}` : "full"}`;

  const payload = await cached(cacheKey, 30_000, async () => {
    let categoryFilter: object = {};
    if (category) {
      const cats = await prisma.category.findMany({ select: { id: true, slug: true, parentId: true } });
      const root = cats.find((c) => c.slug === category);
      if (!root) {
        categoryFilter = { id: "__none__" };
      } else {
        const byParent = new Map<string, string[]>();
        for (const c of cats) {
          if (c.parentId) {
            const arr = byParent.get(c.parentId) ?? [];
            arr.push(c.id);
            byParent.set(c.parentId, arr);
          }
        }
        const ids: string[] = [];
        const stack = [root.id];
        while (stack.length) {
          const cur = stack.pop()!;
          ids.push(cur);
          for (const childId of byParent.get(cur) ?? []) stack.push(childId);
        }
        categoryFilter = { OR: [{ categoryId: { in: ids } }, { categoryLinks: { some: { categoryId: { in: ids } } } }] };
      }
    }

    const where: Prisma.ProductWhereInput = { isActive: true, deletedAt: null, ...categoryFilter };

    if (!wantsPagination) {
      const result = await queryProductList(where);
      return result.items;
    }

    const result = await queryProductList(where, page, pageSize);
    if (!result.paginated) return result.items;

    return {
      items: result.items,
      page,
      pageSize,
      total: result.total,
      totalPages: Math.max(1, Math.ceil(result.total / pageSize)),
      hasMore: page * pageSize < result.total,
    };
  });

  applyPublicCache(res);
  res.json(payload);
});

app.get("/api/products/:slug", async (req, res) => {
  const cacheKey = `product:${req.params.slug}`;
  const product = await cached(cacheKey, 30_000, async () => {
    const found = await prisma.product.findUnique({
      where: { slug: req.params.slug },
      include: {
        category: { select: { id: true, name: true, slug: true } },
        categoryLinks: { select: { categoryId: true, category: { select: { id: true, name: true, slug: true } } } },
        imagesDetails: { orderBy: { sortOrder: "asc" } },
        attributes: { include: { values: true }, orderBy: { createdAt: "asc" } },
        variations: {
          where: { status: "active" },
          include: { attributes: { include: { attribute: { select: { id: true, name: true } }, value: true } } },
          orderBy: { createdAt: "asc" },
        },
        reviews: {
          where: { isApproved: true },
          include: { user: { select: { name: true } } },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    return found && found.isActive && !found.deletedAt ? found : null;
  });
  if (!product) {
    purgeCache(cacheKey);
    return res.status(404).json({ error: "Product not found" });
  }
  applyPublicCache(res);
  res.json(product);
});

const credentialsSchema = z.object({ email: z.string().email(), password: z.string().min(8).max(128) });

app.post("/api/auth/sign-up", rateLimit({ windowMs: 15 * 60_000, max: 10, message: "Too many sign-up attempts. Please try again later." }), async (req, res) => {
  const data = credentialsSchema.extend({ name: z.string().trim().min(2).max(100) }).safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid registration data" });
  if (await prisma.user.findUnique({ where: { email: data.data.email } })) return res.status(409).json({ error: "Email already registered" });
  const user = await prisma.user.create({
    data: { name: data.data.name, email: data.data.email, passwordHash: await bcrypt.hash(data.data.password, 12) },
  });
  const token = makeSessionToken();
  await prisma.session.create({ data: { userId: user.id, token, expiresAt: new Date(Date.now() + SESSION_MAX_AGE_MS) } });
  setSessionCookie(req, res, token);
  const verificationToken = makeSessionToken();
  await prisma.user.update({ where: { id: user.id }, data: { emailVerificationToken: verificationToken, emailVerificationExpiry: new Date(Date.now() + VERIFICATION_TTL_MS) } });
  sendEmailVerification(user.email, user.name, `${appBaseUrl()}/verify-email?token=${verificationToken}`).catch((err) => console.error("verification mail failed:", err.message));
  res.status(201).json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.post("/api/auth/sign-in", rateLimit({ windowMs: 15 * 60_000, max: 10, message: "Too many sign-in attempts from this network. Please try again later." }), rateLimit({ windowMs: 15 * 60_000, max: 5, keyGenerator: (req) => String(req.body?.email ?? "missing").trim().toLowerCase(), message: "Too many attempts for this account. Please try again later." }), async (req, res) => {
  const data = credentialsSchema.safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid credentials" });
  const user = await prisma.user.findUnique({ where: { email: data.data.email } });
  if (!user || !(await bcrypt.compare(data.data.password, user.passwordHash)))
    return res.status(401).json({ error: "Incorrect email or password" });
  const token = makeSessionToken();
  await prisma.session.create({ data: { userId: user.id, token, expiresAt: new Date(Date.now() + SESSION_MAX_AGE_MS) } });
  setSessionCookie(req, res, token);
  res.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } });
});

app.get("/api/auth/me", requireAuth, async (req, res) => res.json({ user: req.user }));
app.post("/api/auth/sign-out", requireAuth, async (req, res) => {
  await prisma.session.delete({ where: { token: req.sessionToken } });
  clearSessionCookie(req, res);
  res.status(204).end();
});

app.post("/api/auth/change-password", requireAuth, rateLimit({ windowMs: 15 * 60_000, max: 10, message: "Too many attempts. Please try again later." }), async (req, res) => {
  const parsed = z.object({ currentPassword: z.string().min(1).max(128), newPassword: z.string().min(8).max(128) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid password payload" });
  const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
  if (!user || !user.passwordHash) return res.status(404).json({ error: "Account not found" });
  if (!(await bcrypt.compare(parsed.data.currentPassword, user.passwordHash)))
    return res.status(400).json({ error: "Current password is incorrect" });
  if (await bcrypt.compare(parsed.data.newPassword, user.passwordHash))
    return res.status(400).json({ error: "New password must be different from the current password" });
  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  const token = makeSessionToken();
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash } }),
    prisma.session.deleteMany({ where: { userId: user.id } }),
    prisma.session.create({ data: { userId: user.id, token, expiresAt: new Date(Date.now() + SESSION_MAX_AGE_MS) } }),
  ]);
  setSessionCookie(req, res, token);
  res.json({ ok: true });
});

function appBaseUrl(): string {
  const raw = process.env.FRONTEND_URL ?? process.env.APP_URL ?? "";
  const first = raw.split(",")[0]?.trim();
  return (first || "http://localhost:3000").replace(/\/+$/, "");
}

const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

app.post("/api/auth/verify-email", rateLimit({ windowMs: 15 * 60_000, max: 20 }), async (req, res) => {
  const parsed = z.object({ token: z.string().min(10).max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid verification link" });
  const user = await prisma.user.findFirst({ where: { emailVerificationToken: parsed.data.token, emailVerificationExpiry: { gt: new Date() } } });
  if (!user) return res.status(400).json({ error: "This verification link is invalid or has expired." });
  await prisma.user.update({ where: { id: user.id }, data: { emailVerified: true, emailVerificationToken: null, emailVerificationExpiry: null } });
  res.json({ ok: true });
});

app.post("/api/auth/resend-verification", requireAuth, rateLimit({ windowMs: 10 * 60_000, max: 3 }), async (req, res) => {
  const user = await prisma.user.findUnique({ where: { id: req.user!.id } });
  if (!user) return res.status(404).json({ error: "Account not found" });
  if (user.emailVerified) return res.json({ ok: true, alreadyVerified: true });
  const token = makeSessionToken();
  await prisma.user.update({ where: { id: user.id }, data: { emailVerificationToken: token, emailVerificationExpiry: new Date(Date.now() + VERIFICATION_TTL_MS) } });
  sendEmailVerification(user.email, user.name, `${appBaseUrl()}/verify-email?token=${token}`).catch((err) => console.error("verification mail failed:", err.message));
  res.json({ ok: true });
});

app.post("/api/auth/forgot-password", rateLimit({ windowMs: 15 * 60_000, max: 5 }), async (req, res) => {
  const parsed = z.object({ email: z.string().email().max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid email address" });
  const user = await prisma.user.findUnique({ where: { email: parsed.data.email } });
  if (user) {
    const token = makeSessionToken();
    await prisma.user.update({ where: { id: user.id }, data: { passwordResetToken: token, passwordResetExpiry: new Date(Date.now() + PASSWORD_RESET_TTL_MS) } });
    sendPasswordReset(user.email, user.name, `${appBaseUrl()}/reset-password?token=${token}`).catch((err) => console.error("password reset mail failed:", err.message));
  }
  res.json({ ok: true });
});

app.post("/api/auth/reset-password", rateLimit({ windowMs: 15 * 60_000, max: 10 }), async (req, res) => {
  const parsed = z.object({ token: z.string().min(10).max(200), password: z.string().min(8).max(128) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Password must be at least 8 characters long." });
  const user = await prisma.user.findFirst({ where: { passwordResetToken: parsed.data.token, passwordResetExpiry: { gt: new Date() } } });
  if (!user) return res.status(400).json({ error: "This reset link is invalid or has expired." });
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  await prisma.$transaction([
    prisma.user.update({ where: { id: user.id }, data: { passwordHash, passwordResetToken: null, passwordResetExpiry: null, emailVerified: true } }),
    prisma.session.deleteMany({ where: { userId: user.id } }),
  ]);
  res.json({ ok: true });
});

// Customer Wishlist
app.get("/api/wishlist", async (req, res) => {
  const token = readSessionToken(req);
  if (!token) return res.json([]);
  const session = await prisma.session.findUnique({ where: { token }, select: { userId: true, expiresAt: true } });
  if (!session || session.expiresAt <= new Date()) return res.json([]);
  res.json(await prisma.wishlist.findMany({ where: { userId: session.userId }, include: { product: { include: { category: true } } } }));
});
app.post("/api/wishlist/:productId", requireAuth, async (req, res) => {
  const productId = String(req.params.productId);
  const where = { userId_productId: { userId: req.user!.id, productId } };
  const existing = await prisma.wishlist.findUnique({ where });
  if (existing) {
    await prisma.wishlist.delete({ where });
    return res.status(204).end();
  }
  await prisma.wishlist.create({ data: { userId: req.user!.id, productId } });
  res.status(201).json({ saved: true });
});

// Product Reviews
app.post("/api/products/:productId/reviews", requireAuth, async (req, res) => {
  const data = z.object({ rating: z.number().int().min(1).max(5), comment: z.string().max(2000).optional() }).safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid review" });
  const productId = String(req.params.productId);
  const review = await prisma.review.upsert({
    where: { productId_userId: { productId, userId: req.user!.id } },
    update: { rating: data.data.rating, comment: data.data.comment, isApproved: false },
    create: { rating: data.data.rating, comment: data.data.comment, productId, userId: req.user!.id, isApproved: false },
  });
  res.status(201).json(review);
});

app.get("/api/account/orders", requireAuth, async (req, res) => {
  const parsed = z.object({ page: z.coerce.number().int().min(1).default(1) }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid order page" });
  const where = { customerId: req.user!.id, deletedAt: null };
  const limit = 40;
  const [items, total] = await Promise.all([
    prisma.order.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (parsed.data.page - 1) * limit, take: limit }),
    prisma.order.count({ where }),
  ]);
  res.json({ items, total, page: parsed.data.page, limit, hasMore: parsed.data.page * limit < total });
});

app.get("/api/admin/push/key", requireAuth, requireRole("ADMIN", "STAFF"), (_req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY ?? "", enabled: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) });
});
app.get("/api/admin/push/status", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const subscriptions = await prisma.pushSubscription.findMany({ where: { userId: req.user!.id }, select: { endpoint: true } });
  res.json({ subscribed: subscriptions.length > 0, enabled: Boolean(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) });
});
app.post("/api/admin/push/subscribe", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const parsed = z.object({ endpoint: z.string().url().max(768), keys: z.object({ p256dh: z.string().min(1).max(255), auth: z.string().min(1).max(255) }) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid push subscription" });
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return res.status(503).json({ error: "Order notifications are not configured on the server" });
  await prisma.pushSubscription.upsert({ where: { endpoint: parsed.data.endpoint }, create: { userId: req.user!.id, endpoint: parsed.data.endpoint, p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth }, update: { userId: req.user!.id, p256dh: parsed.data.keys.p256dh, auth: parsed.data.keys.auth } });
  res.json({ ok: true });
});
app.delete("/api/admin/push/subscribe", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const endpoint = typeof req.body?.endpoint === "string" ? req.body.endpoint : "";
  if (endpoint) await prisma.pushSubscription.deleteMany({ where: { endpoint, userId: req.user!.id } });
  res.json({ ok: true });
});

async function pushOne(item: { id: string; userId: string; endpoint: string; p256dh: string; auth: string }, eventKey: string, payload: { title: string; body: string; url: string; tag: string }) {
  if (await prisma.pushNotificationEvent.findUnique({ where: { userId_eventKey: { userId: item.userId, eventKey } }, select: { id: true } })) return;
  try {
    await webpush.sendNotification({ endpoint: item.endpoint, keys: { p256dh: item.p256dh, auth: item.auth } }, JSON.stringify(payload));
    await prisma.pushNotificationEvent.create({ data: { userId: item.userId, eventKey } });
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode === 404 || statusCode === 410) await prisma.pushSubscription.deleteMany({ where: { endpoint: item.endpoint } }).catch(() => {});
    else console.error("admin push failed:", error);
  }
}

app.post("/api/admin/push/test", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return res.status(503).json({ error: "Push is not configured. Set the VAPID environment variables." });
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const subscriptions = await prisma.pushSubscription.findMany({ where: { userId: req.user!.id } });
  if (!subscriptions.length) return res.status(404).json({ error: "Enable notifications on this device first." });
  await Promise.all(subscriptions.map((item) => pushOne(item, `test:${randomUUID()}`, { title: "YesFashion Admin test", body: "Push notifications are working on this device.", url: "/admin", tag: "admin-test" })));
  res.json({ ok: true, sent: subscriptions.length });
});

async function adminPushSubscriptions() {
  const subscriptions = await prisma.pushSubscription.findMany();
  const admins = await prisma.user.findMany({ where: { id: { in: subscriptions.map((item) => item.userId) }, role: { in: ["ADMIN", "STAFF"] } }, select: { id: true } });
  const allowed = new Set(admins.map((user) => user.id));
  return subscriptions.filter((item) => allowed.has(item.userId));
}

async function notifyAdminsOfOrder(orderId: string, total: number) {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT } = process.env;
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY) return;
  try {
    webpush.setVapidDetails(VAPID_SUBJECT || "mailto:admin@example.com", VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    const subscriptions = await adminPushSubscriptions();
    await Promise.all(subscriptions.map((item) => pushOne(item, `new-order:${orderId}`, { title: "New order received", body: `Order #${orderId.slice(0, 8).toUpperCase()} · ৳${total.toLocaleString("en-BD")}`, url: `/admin?section=orders&orderId=${encodeURIComponent(orderId)}`, tag: `new-order-${orderId}` })));
  } catch (error) { console.error("order push delivery failed:", error); }
}

let pushSweepRunning = false;
async function notifyAdminBacklogAndStock() {
  if (pushSweepRunning || !process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return;
  pushSweepRunning = true;
  try {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    const cutoff = new Date(Date.now() - 2 * 86400000);
    const [pending, lowStock, subscriptions] = await Promise.all([
      prisma.order.findMany({ where: { deletedAt: null, status: "PENDING", createdAt: { lt: cutoff } }, select: { id: true }, take: 250 }),
      prisma.product.findMany({ where: { deletedAt: null, manageStock: true, stock: { lte: 5 }, isActive: true }, select: { id: true, name: true, stock: true }, take: 250 }),
      adminPushSubscriptions(),
    ]);
    await Promise.all(subscriptions.flatMap((subscription) => [
      ...pending.map((order) => pushOne(subscription, `pending-over-2d:${order.id}`, { title: "Order pending over 2 days", body: `Order #${order.id.slice(0, 8).toUpperCase()} still needs attention.`, url: `/admin?section=orders&orderId=${encodeURIComponent(order.id)}`, tag: `pending-${order.id}` })),
      ...lowStock.map((product) => pushOne(subscription, `low-stock:${product.id}`, { title: "Low stock alert", body: `${product.name}: ${product.stock} left.`, url: "/admin?section=products", tag: `low-stock-${product.id}` })),
    ]));
  } catch (error) { console.error("admin alert sweep failed:", error); }
  finally { pushSweepRunning = false; }
}
const sha256 = (value: string) => createHash("sha256").update(value.trim().toLowerCase()).digest("hex");

async function sendAdminTrackingPurchase(order: { id: string; ipAddress: string; customerId: string | null; status: string; shippingDetails: unknown; orderItems: unknown; totalAmount: unknown; createdAt: Date }, req: express.Request) {
  const settings = await getTrackingSettings();
  const details = (order.shippingDetails ?? {}) as Record<string, unknown>;
  const items = Array.isArray(order.orderItems) ? order.orderItems as Array<{ productId?: string; sku?: string; name?: string; qty?: number; price?: number }> : [];
  const email = String(details.email ?? "").trim().toLowerCase();
  const phone = String(details.phone ?? "").replace(/\D/g, "");
  const eventId = `Purchase_${order.id}`;
  const value = Number(order.totalAmount) || 0;
  const claim = async (provider: string) => {
    const where = { orderId_provider: { orderId: order.id, provider } };
    const prior = await prisma.trackingPurchaseEvent.findUnique({ where });
    if (prior?.status === "SENT" || prior?.status === "PROCESSING") return false;
    if (prior) return (await prisma.trackingPurchaseEvent.updateMany({ where: { id: prior.id, status: "FAILED" }, data: { status: "PROCESSING" } })).count === 1;
    else await prisma.trackingPurchaseEvent.create({ data: { orderId: order.id, provider, status: "PROCESSING" } });
    return true;
  };
  const finish = (provider: string, status: "SENT" | "FAILED") => prisma.trackingPurchaseEvent.update({ where: { orderId_provider: { orderId: order.id, provider } }, data: { status } });
  const transmit = async (provider: "META" | "GA4" | "TIKTOK", eventName: string, send: () => Promise<Response>) => {
    if (!await claim(provider)) return;
    try {
      const response = await send();
      let ok = response.ok;
      if (ok && provider === "TIKTOK") { const result = await response.json().catch(() => null) as { code?: number } | null; ok = result?.code === 0; }
      await finish(provider, ok ? "SENT" : "FAILED");
      if (!ok) console.error(`tracking ${provider} Purchase rejected (${response.status})`);
    }
    catch { await finish(provider, "FAILED"); console.error(`tracking ${provider} Purchase request failed`); }
  };
  if (settings.metaEnabled && settings.metaSendServerEvents && settings.metaFirePurchaseFromAdmin && (settings.metaPurchaseStatuses as string[] | null)?.includes(order.status) && /^\d{5,20}$/.test(settings.metaPixelId ?? "") && settings.metaAccessTokenEncrypted) {
    const token = decryptTrackingSecret(settings.metaAccessTokenEncrypted)!;
    const userData: Record<string, unknown> = { client_ip_address: order.ipAddress, client_user_agent: req.get("user-agent") ?? "" };
    if (email) userData.em = [sha256(email)]; if (phone) userData.ph = [sha256(phone)]; if (order.customerId) userData.external_id = [sha256(order.customerId)];
    const metaContents = items.flatMap((item) => {
      const sku = typeof item.sku === "string" ? item.sku.trim() : "";
      const productId = typeof item.productId === "string" ? item.productId.trim() : "";
      const id = sku || productId;
      if (!id) return [];
      const quantity = Number.isFinite(item.qty) && (item.qty ?? 0) > 0 ? Math.floor(item.qty!) : 1;
      const itemPrice = Number.isFinite(item.price) && (item.price ?? -1) >= 0 ? item.price! : 0;
      return [{ id, quantity, item_price: itemPrice }];
    });
    const customData = { value, currency: "BDT", content_type: "product", content_ids: metaContents.map(item => item.id), contents: metaContents, num_items: items.reduce((n, x) => n + (x.qty ?? 1), 0), order_id: order.id };
    await transmit("META", "Purchase", () => fetch(`https://graph.facebook.com/v27.0/${settings.metaPixelId}/events?access_token=${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ data: [{ event_name: "Purchase", event_time: Math.floor(order.createdAt.getTime() / 1000), event_id: eventId, event_source_url: `${req.protocol}://${req.get("host")}/order-success`, action_source: "website", user_data: userData, custom_data: customData }], ...(settings.metaTestEventCode ? { test_event_code: settings.metaTestEventCode } : {}) }) }));
  }
  if (settings.gaEnabled && settings.gaFirePurchaseFromAdmin && (settings.gaPurchaseStatuses as string[] | null)?.includes(order.status) && /^G-[A-Z0-9]+$/i.test(settings.gaMeasurementId ?? "") && settings.gaApiSecretEncrypted) {
    const secret = decryptTrackingSecret(settings.gaApiSecretEncrypted)!;
    await transmit("GA4", "purchase", () => fetch(`https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(settings.gaMeasurementId!)}&api_secret=${encodeURIComponent(secret)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: sha256(order.customerId || order.id).slice(0, 16) + ".1", events: [{ name: "purchase", params: { transaction_id: order.id, event_id: eventId, value, currency: "BDT", items: items.map(x => ({ item_id: x.productId ?? x.name, item_name: x.name, quantity: x.qty ?? 1, price: x.price ?? 0 })) } }] }) }));
  }
  if (settings.tiktokEnabled && settings.tiktokSendServerEvents && settings.tiktokFirePurchaseFromAdmin && (settings.tiktokPurchaseStatuses as string[] | null)?.includes(order.status) && /^[A-Z0-9]{5,30}$/i.test(settings.tiktokPixelId ?? "") && settings.tiktokAccessTokenEncrypted) {
    const token = decryptTrackingSecret(settings.tiktokAccessTokenEncrypted)!;
    const storedTracking = details._tracking && typeof details._tracking === "object" ? details._tracking as Record<string, unknown> : {};
    const user: Record<string, unknown> = { ip: order.ipAddress, user_agent: req.get("user-agent") ?? "" };
    if (email) user.email = sha256(email); if (phone) user.phone = sha256(phone); if (order.customerId) user.external_id = sha256(order.customerId);
    if (typeof storedTracking.ttclid === "string" && storedTracking.ttclid) user.ttclid = storedTracking.ttclid;
    if (typeof storedTracking.ttp === "string" && storedTracking.ttp) user.ttp = storedTracking.ttp;
    const tiktokContents = items.map((item) => ({ content_id: item.sku?.trim() || item.productId || "", content_name: item.name ?? "", quantity: item.qty ?? 1, price: item.price ?? 0 }));
    const properties = tiktokEventProperties({ value, currency: "BDT", content_type: "product", content_ids: tiktokContents.map((item) => item.content_id), contents: tiktokContents });
    await transmit("TIKTOK", "CompletePayment", () => fetch("https://business-api.tiktok.com/open_api/v1.3/event/track/", { method: "POST", headers: { "Content-Type": "application/json", "Access-Token": token }, body: JSON.stringify({ event_source: "web", event_source_id: settings.tiktokPixelId, data: [{ event: "CompletePayment", event_id: eventId, event_time: Math.floor(order.createdAt.getTime() / 1000), user, page: { url: `${req.protocol}://${req.get("host")}/order-success` }, properties }], ...(settings.tiktokTestEventCode ? { test_event_code: settings.tiktokTestEventCode } : {}) }) }));
  }
}
const trackingBrowserEvent = z.object({ event_name: z.enum(["PageView", "ViewContent", "AddToCart", "InitiateCheckout", "Purchase"]), event_id: z.string().min(1).max(191), event_source_url: z.string().url().max(2048), event_data: z.record(z.string(), z.unknown()).default({}), fbp: z.string().max(255).optional(), fbc: z.string().max(255).optional(), ttclid: z.string().max(1000).optional(), ttp: z.string().max(255).optional(), email: z.string().email().max(320).optional(), phone: z.string().max(40).optional() });

app.post("/api/tracking/meta-event", rateLimit({ windowMs: 60_000, max: 120 }), async (req, res) => {
  const parsed = trackingBrowserEvent.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid tracking event" });
  const s = await getTrackingSettings();
  if (!s.metaEnabled || !s.metaSendServerEvents || !/^\d{5,20}$/.test(s.metaPixelId ?? "") || !s.metaAccessTokenEncrypted) return res.json({ ok: true, sent: false });
  if (parsed.data.event_name === "Purchase" && s.metaFirePurchaseFromAdmin) return res.json({ ok: true, sent: false });
  if (/bot|crawler|spider|facebookexternalhit/i.test(req.get("user-agent") ?? "")) return res.json({ ok: true, sent: false });
  const token = decryptTrackingSecret(s.metaAccessTokenEncrypted)!;
  const userData: Record<string, unknown> = { client_ip_address: req.ip, client_user_agent: req.get("user-agent") ?? "" };
  if (parsed.data.email) userData.em = [sha256(parsed.data.email)]; if (parsed.data.phone) userData.ph = [sha256(parsed.data.phone.replace(/\D/g, ""))];
  if (parsed.data.fbp) userData.fbp = parsed.data.fbp; if (parsed.data.fbc) userData.fbc = parsed.data.fbc;
  const rawContents = Array.isArray(parsed.data.event_data.contents) ? parsed.data.event_data.contents : [];
  const legacyContentId = parsed.data.event_data.content_id;
  const rawIds = Array.isArray(parsed.data.event_data.content_ids)
    ? parsed.data.event_data.content_ids
    : typeof legacyContentId === "string"
      ? [legacyContentId]
      : Array.isArray(legacyContentId)
        ? legacyContentId
        : [];
  const contents = rawContents.flatMap((raw, index) => {
    const item = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
    const rawId = item.id ?? item.content_id ?? rawIds[index];
    const id = typeof rawId === "string" ? rawId.trim() : "";
    if (!id) return [];
    const quantity = typeof item.quantity === "number" && Number.isFinite(item.quantity) && item.quantity > 0 ? Math.floor(item.quantity) : 1;
    const rawPrice = item.item_price ?? item.price;
    const item_price = typeof rawPrice === "number" && Number.isFinite(rawPrice) && rawPrice >= 0 ? rawPrice : 0;
    return [{ id, quantity, item_price }];
  });
  if (!contents.length) {
    for (const rawId of rawIds) {
      const id = typeof rawId === "string" ? rawId.trim() : "";
      if (id) contents.push({ id, quantity: 1, item_price: 0 });
    }
  }
  const otherEventData = { ...parsed.data.event_data };
  delete otherEventData.content_id;
  const eventData = {
    ...otherEventData,
    ...(contents.length ? { content_type: "product", content_ids: contents.map(item => item.id), contents } : {}),
  };
  const body = { data: [{ event_name: parsed.data.event_name, event_time: Math.floor(Date.now() / 1000), event_id: parsed.data.event_id, event_source_url: parsed.data.event_source_url, action_source: "website", user_data: userData, ...(Object.keys(eventData).length ? { custom_data: eventData } : {}) }], ...(s.metaTestEventCode ? { test_event_code: s.metaTestEventCode } : {}) };
  try {
    const response = await fetch(`https://graph.facebook.com/v27.0/${s.metaPixelId}/events?access_token=${encodeURIComponent(token)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    res.json({ ok: response.ok, sent: true });
  } catch { res.json({ ok: false, sent: true }); }
});

app.post("/api/tracking/ga4-event", rateLimit({ windowMs: 60_000, max: 120 }), async (req, res) => {
  const parsed = trackingBrowserEvent.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid tracking event" });
  const s = await getTrackingSettings();
  const measurementId = s.gaMeasurementId ?? "";
  if (!s.gaEnabled || !/^G-[A-Z0-9]+$/i.test(measurementId) || !s.gaApiSecretEncrypted) return res.json({ ok: true, sent: false });
  if (parsed.data.event_name === "Purchase" && s.gaFirePurchaseFromAdmin) return res.json({ ok: true, sent: false });
  const secret = decryptTrackingSecret(s.gaApiSecretEncrypted)!;
  const names: Record<string, string> = { PageView: "page_view", ViewContent: "view_item", AddToCart: "add_to_cart", InitiateCheckout: "begin_checkout", Purchase: "purchase" };
  const cookie = req.get("cookie")?.match(/(?:^|;\s*)_ga=GA\d+\.\d+\.(\d+\.\d+)/)?.[1];
  const clientId = cookie ?? `${parseInt(sha256(req.ip ?? "").slice(0, 8), 16)}.${parseInt(sha256(req.get("user-agent") ?? "").slice(0, 8), 16)}`;
  const response = await fetch(`https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(secret)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ client_id: clientId, events: [{ name: names[parsed.data.event_name], params: { ...parsed.data.event_data, event_id: parsed.data.event_id } }] }) });
  res.json({ ok: response.ok, sent: true });
});

app.post("/api/tracking/tiktok-event", rateLimit({ windowMs: 60_000, max: 120 }), async (req, res) => {
  const parsed = trackingBrowserEvent.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid tracking event" });
  const s = await getTrackingSettings();
  if (!s.tiktokEnabled || !s.tiktokSendServerEvents || !/^[A-Z0-9]{5,30}$/i.test(s.tiktokPixelId ?? "") || !s.tiktokAccessTokenEncrypted) return res.json({ ok: true, sent: false });
  if (parsed.data.event_name === "Purchase" && s.tiktokFirePurchaseFromAdmin) return res.json({ ok: true, sent: false });
  const token = decryptTrackingSecret(s.tiktokAccessTokenEncrypted)!;
  const names: Record<string, string> = { PageView: "PageView", ViewContent: "ViewContent", AddToCart: "AddToCart", InitiateCheckout: "InitiateCheckout", Purchase: "CompletePayment" };
  const user: Record<string, unknown> = { ip: req.ip, user_agent: req.get("user-agent") ?? "" };
  if (parsed.data.ttclid) user.ttclid = parsed.data.ttclid;
  if (parsed.data.ttp) user.ttp = parsed.data.ttp;
  if (parsed.data.email) user.email = sha256(parsed.data.email); if (parsed.data.phone) user.phone = sha256(parsed.data.phone.replace(/\D/g, ""));
  const properties = tiktokEventProperties(parsed.data.event_data);
  const response = await fetch("https://business-api.tiktok.com/open_api/v1.3/event/track/", { method: "POST", headers: { "Content-Type": "application/json", "Access-Token": token }, body: JSON.stringify({ event_source: "web", event_source_id: s.tiktokPixelId, data: [{ event: names[parsed.data.event_name], event_id: parsed.data.event_id, event_time: Math.floor(Date.now() / 1000), user, page: { url: parsed.data.event_source_url }, properties }], ...(s.tiktokTestEventCode ? { test_event_code: s.tiktokTestEventCode } : {}) }) });
  const result = response.ok ? await response.json().catch(() => ({})) as { code?: number } : {};
  res.json({ ok: response.ok && (!("code" in result) || result.code === 0), sent: true });
});

// Coupons Validation API
app.post("/api/coupons/validate", rateLimit({ windowMs: 5 * 60_000, max: 40, message: "Too many coupon attempts. Please try again later." }), async (req, res) => {
  const data = z.object({ code: z.string().trim().toUpperCase(), subtotal: z.number().nonnegative(), categoryIds: z.array(z.string()).default([]) }).safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid coupon request" });
  const coupon = await prisma.coupon.findUnique({ where: { code: data.data.code } });
  const now = new Date();
  if (
    !coupon ||
    !coupon.isActive ||
    (coupon.startsAt && coupon.startsAt > now) ||
    (coupon.expiresAt && coupon.expiresAt < now) ||
    (coupon.usageLimit && coupon.usedCount >= coupon.usageLimit) ||
    (coupon.minSpend && data.data.subtotal < Number(coupon.minSpend))
  )
    return res.status(404).json({ error: "Coupon is invalid or expired" });

  const legacyOrKnownCategories = await prisma.category.findMany({
    where: { OR: [{ id: { in: data.data.categoryIds } }, { slug: { in: data.data.categoryIds } }] },
    select: { id: true },
  });
  const submittedCategoryIds = new Set([...data.data.categoryIds, ...legacyOrKnownCategories.map((category) => category.id)]);
  const permitted = !coupon.applicableCategoryIds || (coupon.applicableCategoryIds as string[]).some((id) => submittedCategoryIds.has(id));
  // Same response as an invalid code so the endpoint cannot be used to tell a
  // real-but-ineligible code apart from a non-existent one.
  if (!permitted) return res.status(404).json({ error: "Coupon is invalid or expired" });

  const raw = coupon.type === "PERCENTAGE" ? (data.data.subtotal * Number(coupon.value)) / 100 : Number(coupon.value);
  const discount = Math.min(raw, coupon.maxDiscount ? Number(coupon.maxDiscount) : raw);
  res.json({ id: coupon.id, code: coupon.code, discount });
});

// Onboarding
app.post("/api/onboarding", rateLimit({ windowMs: 15 * 60_000, max: 5, message: "Too many setup attempts. Please wait before trying again." }), async (req, res) => {
  const parsed = onboardingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid onboarding data", issues: parsed.error.flatten() });
  const configuredSetupToken = process.env.INITIAL_ADMIN_SETUP_TOKEN;
  if (!configuredSetupToken || configuredSetupToken.length < 32) {
    return res.status(503).json({ error: "Initial setup is not enabled. Configure a temporary setup token or create the initial administrator through the secure CLI." });
  }
  const providedSetupToken = Buffer.from(parsed.data.setupToken, "utf8");
  const expectedSetupToken = Buffer.from(configuredSetupToken, "utf8");
  if (providedSetupToken.length !== expectedSetupToken.length || !timingSafeEqual(providedSetupToken, expectedSetupToken)) {
    return res.status(403).json({ error: "Initial setup authorization failed." });
  }
  const passwordHash = await bcrypt.hash(parsed.data.password, 12);
  const setupResult = await prisma.$transaction(async tx => {
    const lock = await tx.$queryRaw<Array<{ got: number | bigint }>>`SELECT GET_LOCK('store_initial_onboarding', 5) AS got`;
    if (!lock.length || Number(lock[0].got) !== 1) return "LOCK_TIMEOUT";
    try {
      const existing = await tx.storeConfig.findUnique({ where: { id: "store-config-singleton" } });
      if (existing?.isOnboarded) return "COMPLETED";
      const duplicateAdmin = await tx.user.findUnique({ where: { email: parsed.data.adminEmail } });
      if (duplicateAdmin) return "DUPLICATE";
      await tx.user.create({ data: { name: parsed.data.adminName, email: parsed.data.adminEmail, passwordHash, role: "ADMIN" } });
      await tx.storeConfig.upsert({
        where: { id: "store-config-singleton" },
        update: { storeName: parsed.data.storeName, themeSettings: parsed.data.themeSettings, featureFlags: defaultFeatureFlags, isOnboarded: true },
        create: { id: "store-config-singleton", storeName: parsed.data.storeName, themeSettings: parsed.data.themeSettings, featureFlags: defaultFeatureFlags, isOnboarded: true },
      });
      return "CREATED";
    } finally {
      await tx.$queryRaw`SELECT RELEASE_LOCK('store_initial_onboarding')`.catch(() => {});
    }
  });
  if (setupResult === "COMPLETED") return res.status(403).json({ error: "Onboarding is already complete" });
  if (setupResult === "DUPLICATE") return res.status(409).json({ error: "An account with this email already exists" });
  if (setupResult === "LOCK_TIMEOUT") return res.status(503).json({ error: "Initial setup is busy. Please retry shortly." });
  delete process.env.INITIAL_ADMIN_SETUP_TOKEN;
  purgeCache("store:");
  res.status(201).json({ message: "Store onboarding completed" });
});

// Create Order API
app.post("/api/checkout/abandoned", rateLimit({ windowMs: 10 * 60_000, max: 60 }), async (req, res) => {
  const parsed = z.object({
    sessionId: z.string().min(16).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    name: z.string().max(191).optional(), phone: z.string().max(32).optional(), email: z.string().max(191).optional(), address: z.string().max(2000).optional(),
    items: z.array(z.object({ name: z.string().max(191), qty: z.number().int().positive(), price: z.number().nonnegative() })).max(50),
    total: z.number().nonnegative(),
    orderSource: z.object({ currentTouch: z.record(z.string(), z.unknown()).optional(), firstTouch: z.record(z.string(), z.unknown()).optional(), lastNonDirectTouch: z.record(z.string(), z.unknown()).optional() }).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid checkout snapshot" });
  const d = parsed.data;
  const snapshot = normalizeOrderSource(d.orderSource ?? { currentTouch: { referrer: req.get("referer") ?? undefined } }, { userAgent: req.get("user-agent") ?? undefined });
  const columns = orderSourceColumns(snapshot);
  const sourceData = { referrer: snapshot.referrer, landingPage: snapshot.landingPage, clickIdValue: snapshot.clickIdValue, inAppBrowser: snapshot.inAppBrowser, facebookPaidEligible: snapshot.facebookPaidEligible, firstTouch: snapshot.firstTouch, lastNonDirectTouch: snapshot.lastNonDirectTouch };
  const { orderSource: _orderSource, ...checkout } = d;
  const abandonedBlock = await findCustomerBlock(normalizeBdPhone(d.phone), req.ip || "").catch(() => null);
  if (abandonedBlock) return res.json({ ok: true, blocked: true });
  await prisma.abandonedCheckout.upsert({ where: { sessionId: d.sessionId }, create: { ...checkout, ...columns, sourceData: sourceData as Prisma.InputJsonValue, total: d.total, items: d.items as Prisma.InputJsonValue }, update: { name: d.name, phone: d.phone, email: d.email, address: d.address, ...columns, sourceData: sourceData as Prisma.InputJsonValue, total: d.total, items: d.items as Prisma.InputJsonValue, updatedAt: new Date() } });
  res.json({ ok: true });
});

app.post("/api/orders", rateLimit({ windowMs: 10 * 60_000, max: 20, message: "Too many order attempts. Please try again later." }), checkIpCooldown, async (req, res) => {
  const schema = z.object({
    paymentMethod: z.string().min(2),
    couponId: z.string().optional(),
    checkoutSessionId: z.string().min(16).max(64).regex(/^[a-zA-Z0-9_-]+$/),
    tracking: z.object({ fbp: z.string().max(255).optional(), fbc: z.string().max(255).optional(), ttclid: z.string().max(1000).optional(), ttp: z.string().max(255).optional(), sourceUrl: z.string().url().max(2048).optional(), checkoutSourceUrl: z.string().url().max(2048).optional(), checkoutEventId: z.string().uuid().optional(), checkoutEventTime: z.number().int().positive().optional(), checkoutData: z.record(z.string(), z.unknown()).optional(), orderSource: z.record(z.string(), z.unknown()).optional() }).optional(),
    shippingDetails: z.record(z.string(), z.unknown()),
    orderItems: z
      .array(
        z.object({
          productId: z.string().min(1),
          qty: z.number().int().positive(),
          variationId: z.string().optional(),
        })
      )
      .min(1)
      .max(50),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid order payload", issues: parsed.error.flatten() });
  if (parsed.data.checkoutSessionId) {
    const existingOrder = await prisma.order.findUnique({ where: { checkoutSessionId: parsed.data.checkoutSessionId } });
    if (existingOrder) return res.status(200).json({ ...existingOrder, idempotentReplay: true });
  }

  class OrderRequestError extends Error {
    constructor(public status: number, message: string, public code?: string, public productId?: string, public variationId?: string) { super(message); }
  }

  const token = readSessionToken(req);
  let customerId: string | undefined;
  if (token) {
    const session = await prisma.session.findUnique({ where: { token }, select: { userId: true, expiresAt: true } });
    if (!session || session.expiresAt <= new Date()) return res.status(401).json({ error: "Session expired. Sign in again or continue as a guest." });
    customerId = session.userId;
  }

  const storeConfig = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { featureFlags: true, paymentConfig: true, checkoutForm: true, shippingConfig: true } });
  const flags = { ...defaultFeatureFlags, ...((storeConfig?.featureFlags as Record<string, boolean> | null) ?? {}) };
  const encryptedPayments = storeConfig?.paymentConfig as { encrypted?: string } | null;
  const payments = encryptedPayments?.encrypted ? (decrypt<PaymentSettings>(encryptedPayments.encrypted) ?? {}) : {};
  const methods = [
    ...(flags.cod ? ["COD"] : []),
    ...(payments.bkash?.enabled && ACTIVE_PAYMENT_GATEWAYS.has("bKash") ? ["bKash"] : []),
    ...(payments.nagad?.enabled && ACTIVE_PAYMENT_GATEWAYS.has("Nagad") ? ["Nagad"] : []),
    ...(payments.sslcommerz?.enabled && ACTIVE_PAYMENT_GATEWAYS.has("SSLCommerz") ? ["SSLCommerz"] : []),
  ];
  if (!methods.includes(parsed.data.paymentMethod)) return res.status(400).json({ error: "Selected payment method is unavailable." });

  const shippingDetails = parsed.data.shippingDetails as Record<string, unknown>;
  const orderShippingDetails = { ...shippingDetails };
  delete orderShippingDetails._tracking;
  const tiktokAttribution = {
    ...(parsed.data.tracking?.ttclid ? { ttclid: parsed.data.tracking.ttclid } : {}),
    ...(parsed.data.tracking?.ttp ? { ttp: parsed.data.tracking.ttp } : {}),
  };
  if (Object.keys(tiktokAttribution).length) orderShippingDetails._tracking = tiktokAttribution;
  const clientSource = parsed.data.tracking?.orderSource as OrderSourceCapture | undefined;
  const currentTouch = clientSource?.currentTouch ?? {
    landingPage: parsed.data.tracking?.checkoutSourceUrl,
    referrer: req.get("referer") ?? undefined,
    capturedAt: Date.now(),
  };
  const sourceSnapshot = normalizeOrderSource({
    currentTouch,
    firstTouch: clientSource?.firstTouch,
    lastNonDirectTouch: clientSource?.lastNonDirectTouch,
  }, { userAgent: req.get("user-agent") ?? undefined });
  orderShippingDetails._source = sourceSnapshot;
  const savedForm = (storeConfig?.checkoutForm as Record<string, Record<string, unknown>> | null) ?? {};
  for (const [key, defaults] of Object.entries(defaultCheckoutForm)) {
    const field = { ...defaults, ...(savedForm[key] ?? {}) };
    if (field.enabled && field.required && (typeof shippingDetails[key] !== "string" || !String(shippingDetails[key]).trim())) {
      return res.status(400).json({ error: `${field.label} is required.` });
    }
  }
  const submittedPhone = String(shippingDetails.phone ?? "").trim();
  const phoneDigits = submittedPhone.replace(/[\s()+-]/g, "");
  if (submittedPhone && !/^(?:01[3-9]\d{8}|8801[3-9]\d{8})$/.test(phoneDigits)) {
    return res.status(400).json({ error: "Enter a valid Bangladesh mobile number (01XXXXXXXXX or 8801XXXXXXXXX).", code: "INVALID_PHONE" });
  }

  const ipAddress = req.ip || "127.0.0.1";
  const customerBlock = await findCustomerBlock(normalizeBdPhone(submittedPhone), ipAddress).catch(() => null);
  if (customerBlock) {
    return res.status(403).json({ error: "দুঃখিত, এই মোবাইল নম্বর / IP থেকে অর্ডার গ্রহণ করা হচ্ছে না। প্রয়োজনে আমাদের সাথে যোগাযোগ করুন।", code: "CUSTOMER_BLOCKED" });
  }
  const requestedItems = new Map<string, { productId: string; variationId?: string; qty: number }>();
  for (const item of parsed.data.orderItems) {
    const key = `${item.productId}:${item.variationId ?? ""}`;
    const qty = (requestedItems.get(key)?.qty ?? 0) + item.qty;
    if (!Number.isSafeInteger(qty)) return res.status(400).json({ error: "Invalid item quantity." });
    requestedItems.set(key, { productId: item.productId, variationId: item.variationId, qty });
  }

  const cents = (value: number | string | { toString(): string }) => Math.round(Number(value) * 100);
  const asMoney = (value: number) => Number((value / 100).toFixed(2));

  let order;
  try {
    order = await prisma.$transaction(async (tx) => {
      const normalizedItems: { productId: string; variationId?: string; name: string; qty: number; price: number; categoryId: string; categoryIds: string[]; sku?: string }[] = [];
      let subtotalCents = 0;

      for (const item of requestedItems.values()) {
        const product = await tx.product.findFirst({ where: { id: item.productId, deletedAt: null }, include: { categoryLinks: { select: { categoryId: true } } } });
        if (!product) throw new OrderRequestError(404, `A product in your cart (ID ${item.productId}) was removed or no longer exists. It has been removed from your cart.`, "PRODUCT_REMOVED", item.productId);
        if (!product.isActive) throw new OrderRequestError(409, `${product.name} is inactive and was removed from your cart.`, "PRODUCT_INACTIVE", product.id);

        let unitPrice: number;
        let name = product.name;
        let sku = product.sku ?? undefined;
        if (product.productType === "VARIABLE") {
          if (!item.variationId) throw new OrderRequestError(400, `Choose an option for ${product.name}.`, "VARIATION_REQUIRED", product.id);
          const variation = await tx.productVariation.findFirst({ where: { id: item.variationId, productId: product.id, status: "active" } });
          if (!variation) throw new OrderRequestError(409, `The selected size or option for ${product.name} is no longer available and was removed from your cart.`, "VARIATION_UNAVAILABLE", product.id, item.variationId);
          unitPrice = variation.salePrice !== null && Number(variation.salePrice) < Number(variation.price) ? cents(variation.salePrice) : cents(variation.price);
          name = `${product.name} (${variation.name})`;
          sku = variation.sku ?? sku;
          if (variation.manageStock) {
            const updated = await tx.productVariation.updateMany({ where: { id: variation.id, productId: product.id, status: "active", stock: { gte: item.qty } }, data: { stock: { decrement: item.qty } } });
            if (updated.count !== 1) throw new OrderRequestError(409, `${name} is out of stock. Reduce the quantity or choose another option.`, "OUT_OF_STOCK", product.id, variation.id);
          }
        } else {
          if (item.variationId) throw new OrderRequestError(400, `The selected option for ${product.name} is invalid. Remove it and add the product again.`, "INVALID_VARIATION", product.id, item.variationId);
          unitPrice = product.salePrice !== null && Number(product.salePrice) < Number(product.price) ? cents(product.salePrice) : cents(product.price);
          if (product.manageStock) {
            const updated = await tx.product.updateMany({ where: { id: product.id, isActive: true, stock: { gte: item.qty } }, data: { stock: { decrement: item.qty } } });
            if (updated.count !== 1) throw new OrderRequestError(409, `${product.name} is out of stock. Reduce the quantity or check back later.`, "OUT_OF_STOCK", product.id);
          }
        }

        const lineTotalCents = unitPrice * item.qty;
        if (!Number.isSafeInteger(lineTotalCents) || !Number.isSafeInteger(subtotalCents + lineTotalCents)) {
          throw new OrderRequestError(400, "Order total exceeds the supported amount.");
        }
        subtotalCents += lineTotalCents;
        normalizedItems.push({ productId: product.id, variationId: item.variationId, name, qty: item.qty, price: asMoney(unitPrice), categoryId: product.categoryId, categoryIds: product.categoryLinks.map((link) => link.categoryId), sku });
      }

      const shippingConfig = (storeConfig?.shippingConfig ?? {}) as ShippingConfig;
      const shippingChoice = String(shippingDetails.shippingOptionId ?? "");
      const configuredOptions = Array.isArray(shippingConfig.options) ? shippingConfig.options : [];
      let shippingCents: number;
      if (configuredOptions.length) {
        const option = configuredOptions.find((item, index) => String(item.id ?? index) === shippingChoice);
        if (!option || typeof option.charge !== "number" || !Number.isFinite(option.charge) || option.charge < 0) {
          throw new OrderRequestError(400, "Select a valid shipping option.");
        }
        shippingCents = Math.round(option.charge * 100);
        shippingDetails.shippingOptionName = option.name ?? "Delivery";
      } else {
        shippingCents = computeShippingCents(subtotalCents, shippingConfig, shippingDetails);
      }
      let discountCents = 0;
      let couponId: string | undefined;
      if (parsed.data.couponId) {
        if (!flags.coupons) throw new OrderRequestError(400, "Coupons are currently unavailable.");
        const coupon = await tx.coupon.findUnique({ where: { id: parsed.data.couponId } });
        const now = new Date();
        if (!coupon || !coupon.isActive || (coupon.startsAt && coupon.startsAt > now) || (coupon.expiresAt && coupon.expiresAt < now) || (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit)) {
          throw new OrderRequestError(400, "Coupon is invalid or expired.");
        }
        if (coupon.minSpend && subtotalCents < cents(coupon.minSpend)) throw new OrderRequestError(400, "Order subtotal does not meet this coupon's minimum spend.");
        const allowedCategories = coupon.applicableCategoryIds as string[] | null;
        if (allowedCategories?.length && !normalizedItems.some((item) => item.categoryIds.some((categoryId) => allowedCategories.includes(categoryId)))) {
          throw new OrderRequestError(400, "Coupon does not apply to items in your cart.");
        }
        const priorUses = await tx.order.count({ where: { deletedAt: null, couponId: coupon.id, ...(customerId ? { customerId } : { ipAddress }) } });
        if (coupon.perUserLimit !== null && priorUses >= coupon.perUserLimit) throw new OrderRequestError(400, "Coupon usage limit reached.");
        const rawDiscount = coupon.type === "PERCENTAGE" ? Math.round((subtotalCents * Number(coupon.value)) / 100) : cents(coupon.value);
        discountCents = Math.min(rawDiscount, coupon.maxDiscount ? cents(coupon.maxDiscount) : rawDiscount, subtotalCents);
        const couponUpdate = await tx.coupon.updateMany({
          where: { id: coupon.id, usedCount: { equals: coupon.usedCount, ...(coupon.usageLimit !== null ? { lt: coupon.usageLimit } : {}) } },
          data: { usedCount: { increment: 1 } },
        });
        if (couponUpdate.count !== 1) throw new OrderRequestError(400, "Coupon usage limit reached.");
        couponId = coupon.id;
      }

      const createdOrder = await tx.order.create({
        data: {
          paymentMethod: parsed.data.paymentMethod,
          checkoutSessionId: parsed.data.checkoutSessionId,
          subtotal: asMoney(subtotalCents),
          shippingCharge: asMoney(shippingCents),
          discountAmount: asMoney(discountCents),
          totalAmount: asMoney(Math.max(0, subtotalCents - discountCents + shippingCents)),
          couponId,
          shippingDetails: orderShippingDetails as Prisma.InputJsonValue,
          ...orderSourceColumns(sourceSnapshot),
          customerName: String(orderShippingDetails.name ?? "").slice(0, 191) || null,
          customerPhone: String(orderShippingDetails.phone ?? "").slice(0, 32) || null,
          orderItems: normalizedItems as Prisma.InputJsonValue,
          ipAddress,
          customerId,
        },
      });
      const searchTokens = orderSearchTokens(String(orderShippingDetails.name ?? ""), String(orderShippingDetails.phone ?? ""));
      if (searchTokens.length) await tx.orderSearchToken.createMany({ data: searchTokens.map((token) => ({ orderId: createdOrder.id, token })) });
      const categoryIds = [...new Set(normalizedItems.map((item) => typeof item.categoryId === "string" ? item.categoryId : null).filter((id): id is string => Boolean(id)))];
      if (categoryIds.length) await tx.orderCategory.createMany({ data: categoryIds.map((categoryId) => ({ orderId: createdOrder.id, categoryId })) });
      await tx.orderStatusHistory.create({ data: { orderId: createdOrder.id, toStatus: createdOrder.status, paymentStatus: createdOrder.paymentStatus } });
      return createdOrder;
    });
  } catch (error) {
    if (error instanceof OrderRequestError) return res.status(error.status).json({ error: error.message, code: error.code, productId: error.productId, variationId: error.variationId });
    if (parsed.data.checkoutSessionId && error instanceof PrismaClientKnownRequestError && error.code === "P2002") {
      const existingOrder = await prisma.order.findUnique({ where: { checkoutSessionId: parsed.data.checkoutSessionId } });
      if (existingOrder) return res.status(200).json({ ...existingOrder, idempotentReplay: true });
    }
    throw error;
  }

  const normalizedItems = order.orderItems as { name: string; qty: number; price: number }[];
  const subtotalAmount = Number(order.subtotal);
  const shippingAmount = Number(order.shippingCharge);
  const discountAmount = Number(order.discountAmount ?? 0);
  const totalAmount = Number(order.totalAmount);
  const customerEmail = String(shippingDetails.email ?? "").trim();
  const shipDetails = (parsed.data.shippingDetails as Record<string, unknown>) ?? {};
  void notifyAdminsOfOrder(order.id, totalAmount);
  sendNewOrderToOwner({
    orderId: order.id,
    customerName: String(shipDetails.name ?? shipDetails.fullname ?? ""),
    customerPhone: String(shipDetails.phone ?? "-"),
    customerEmail,
    items: normalizedItems.map((i) => ({ name: i.name, qty: i.qty, price: i.price })),
    subtotal: subtotalAmount,
    shippingCharge: shippingAmount,
    discountAmount,
    totalAmount,
    paymentMethod: parsed.data.paymentMethod,
  }).catch((err) => console.error("owner notification mail failed:", err.message));
  if (customerEmail) {
    sendOrderConfirmation({
      orderId: order.id,
      customerEmail,
      customerName: String(shipDetails.name ?? shipDetails.fullname ?? ""),
      items: normalizedItems.map((i) => ({ name: i.name, qty: i.qty, price: i.price })),
      subtotal: subtotalAmount,
      shippingCharge: shippingAmount,
      discountAmount,
      totalAmount,
      paymentMethod: parsed.data.paymentMethod,
    }).catch((err) => console.error("order confirmation mail failed:", err.message));
  }

  if (parsed.data.checkoutSessionId) {
    await prisma.abandonedCheckout.updateMany({ where: { sessionId: parsed.data.checkoutSessionId }, data: { convertedAt: new Date() } }).catch((err) => console.error("checkout conversion tracking failed:", err.message));
  }

  res.status(201).json(order);
});

// --- ADMIN API ENDPOINTS ---

const dashboardAggregateCache = new Map<string, { expiresAt: number; value: unknown }>();

app.get("/api/admin/dashboard", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const days = Math.min(30, Math.max(7, Number(req.query.days) || 7));
  const now = new Date(); const today = new Date(`${now.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" })}T00:00:00+06:00`);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  const from = new Date(today); from.setDate(from.getDate() - days + 1);
  const requestedDate = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : null;
  const preset = typeof req.query.preset === "string" ? req.query.preset : "date";
  const selectedStart = requestedDate ? new Date(`${requestedDate}T00:00:00+06:00`) : today;
  let selectedEnd = new Date(selectedStart.getTime() + 86400000);
  if (preset === "yesterday") { selectedStart.setTime(today.getTime() - 86400000); selectedEnd = new Date(today); }
  else if (preset === "7days") { selectedStart.setTime(today.getTime() - 6 * 86400000); selectedEnd = new Date(today.getTime() + 86400000); }
  else if (preset === "month") { selectedStart.setTime(new Date(`${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }).slice(0, 7)}-01T00:00:00+06:00`).getTime()); selectedEnd = new Date(today.getTime() + 86400000); }
  const cacheKey = `store-config-singleton:${req.user?.id ?? req.user?.role}:${days}:${preset}:${requestedDate ?? ""}`;
  const dashboardCached = dashboardAggregateCache.get(cacheKey);
  if (dashboardCached && dashboardCached.expiresAt > Date.now()) return res.json(dashboardCached.value);
  const dhakaToday = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) + "T00:00:00+06:00");
  const dhakaTomorrow = new Date(dhakaToday.getTime() + 86400000);
  const twoDaysAgo = new Date(dhakaToday.getTime() - 2 * 86400000);
  const scopedCategories = req.user?.role === "STAFF" && Array.isArray(req.user.allowedCategories) ? req.user.allowedCategories.filter((id): id is string => typeof id === "string") : [];
  const dashboardScope: Prisma.OrderWhereInput = scopedCategories.length ? { orderCategories: { some: { categoryId: { in: scopedCategories } } } } : {};
  const rawCategoryFilter = scopedCategories.length ? Prisma.sql` AND EXISTS (SELECT 1 FROM OrderCategory oc WHERE oc.orderId = o.id AND oc.categoryId IN (${Prisma.join(scopedCategories)}))` : Prisma.empty;
  const [productCount, lowStock, customers, pendingReviews, summaryRows] = await Promise.all([
    prisma.product.count({ where: { deletedAt: null } }),
    prisma.product.findMany({ where: { deletedAt: null, manageStock: true, stock: { lte: 5 } }, select: { id: true, name: true, stock: true }, take: 20 }),
    prisma.user.count({ where: { role: "CUSTOMER" } }),
    prisma.review.count({ where: { isApproved: false } }),
    prisma.$queryRaw<Array<{ status: string; count: bigint; amount: unknown; paidCount: bigint; paidAmount: unknown; codCount: bigint; codAmount: unknown; pendingRevenueCount: bigint; pendingRevenueAmount: unknown }>>`SELECT o.status, COUNT(*) AS count, SUM(o.totalAmount) AS amount, SUM(o.paymentStatus = 'PAID') AS paidCount, SUM(CASE WHEN o.paymentStatus = 'PAID' THEN o.totalAmount ELSE 0 END) AS paidAmount, SUM(o.status = 'DELIVERED' AND o.paymentMethod = 'COD' AND o.paymentStatus <> 'PAID') AS codCount, SUM(CASE WHEN o.status = 'DELIVERED' AND o.paymentMethod = 'COD' AND o.paymentStatus <> 'PAID' THEN o.totalAmount ELSE 0 END) AS codAmount, SUM(o.status IN ('PENDING','HOLD','CONFIRMED','IN_COURIER','SHIPPED') AND o.paymentStatus = 'UNPAID') AS pendingRevenueCount, SUM(CASE WHEN o.status IN ('PENDING','HOLD','CONFIRMED','IN_COURIER','SHIPPED') AND o.paymentStatus = 'UNPAID' THEN o.totalAmount ELSE 0 END) AS pendingRevenueAmount FROM \`Order\` o WHERE o.deletedAt IS NULL${rawCategoryFilter} GROUP BY o.status`,
  ]);
  const courierRows = await prisma.$queryRaw<Array<{ courierKey: string; courierName: string; status: string; courierStatus: string; paymentStatus: string; count: bigint; amount: unknown }>>`SELECT LOWER(TRIM(COALESCE(NULLIF(o.courierName, ''), 'Unknown courier'))) AS courierKey, MAX(COALESCE(NULLIF(TRIM(o.courierName), ''), 'Unknown courier')) AS courierName, o.status, LOWER(COALESCE(JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$.sfStatus')), JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$.pathaoStatusSlug')), JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$.redxStatus')), JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$.carrybeeStatus')), '')) AS courierStatus, o.paymentStatus, COUNT(*) AS count, SUM(o.totalAmount) AS amount FROM \`Order\` o WHERE o.deletedAt IS NULL AND ((o.courierName IS NOT NULL AND TRIM(o.courierName) <> '') OR (o.courierTrackingId IS NOT NULL AND TRIM(o.courierTrackingId) <> ''))${rawCategoryFilter} GROUP BY courierKey, o.status, courierStatus, o.paymentStatus`;
  const [paymentGroups, todayStats, yesterdayStats] = await Promise.all([
    prisma.order.groupBy({ by: ["paymentStatus"], where: { deletedAt: null, ...dashboardScope, createdAt: { gte: from } }, _count: { _all: true }, _sum: { totalAmount: true } }),
    prisma.order.aggregate({ where: { deletedAt: null, ...dashboardScope, createdAt: { gte: today } }, _count: { _all: true }, _sum: { totalAmount: true } }),
    prisma.order.aggregate({ where: { deletedAt: null, ...dashboardScope, createdAt: { gte: yesterday, lt: today }, status: { not: "CANCELLED" } }, _count: { _all: true }, _sum: { totalAmount: true } }),
  ]);
  const [recentOrders, oldPending, deliveredUnpaid, confirmedUnsent] = await Promise.all([
    prisma.order.findMany({ where: { deletedAt: null, ...dashboardScope }, orderBy: { createdAt: "desc" }, take: 20, select: { id: true, status: true, paymentStatus: true, totalAmount: true, createdAt: true } }),
    prisma.order.findMany({ where: { deletedAt: null, ...dashboardScope, status: "PENDING", createdAt: { lt: new Date(Date.now() - 2 * 86400000) } }, orderBy: { createdAt: "asc" }, take: 20 }),
    prisma.order.findMany({ where: { deletedAt: null, ...dashboardScope, status: "DELIVERED", paymentMethod: "COD", paymentStatus: { not: "PAID" } }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.order.findMany({ where: { deletedAt: null, ...dashboardScope, status: "CONFIRMED", courierTrackingId: null }, orderBy: { createdAt: "desc" }, take: 20 }),
  ]);
  const [trendRows, selectedOrders, selectedCheckouts] = await Promise.all([
    prisma.$queryRaw<Array<{ day: Date; gross: unknown; paid: unknown }>>`SELECT DATE(DATE_ADD(o.createdAt, INTERVAL 6 HOUR)) AS day, SUM(o.totalAmount) AS gross, SUM(CASE WHEN o.paymentStatus = 'PAID' THEN o.totalAmount ELSE 0 END) AS paid FROM \`Order\` o WHERE o.deletedAt IS NULL AND o.createdAt >= ${selectedStart} AND o.createdAt < ${selectedEnd}${rawCategoryFilter} GROUP BY DATE(DATE_ADD(o.createdAt, INTERVAL 6 HOUR)) ORDER BY day ASC`,
    prisma.order.findMany({ where: { deletedAt: null, ...dashboardScope, createdAt: { gte: selectedStart, lt: selectedEnd } }, orderBy: { createdAt: "desc" }, take: 10, select: { id: true, status: true, paymentStatus: true, totalAmount: true, createdAt: true, customerId: true, shippingDetails: true, orderItems: true, courierName: true, courierTrackingId: true, source: true, medium: true, campaign: true, adContent: true, placement: true, clickIdType: true } }),
    prisma.abandonedCheckout.findMany({ where: { convertedAt: null, updatedAt: { gte: selectedStart, lt: selectedEnd } }, orderBy: { updatedAt: "desc" }, take: 100 }),
  ]);
  const [priorDayTotals, selectedStatusGroups, selectedDateTotals] = await Promise.all([
    prisma.order.aggregate({ where: { deletedAt: null, ...dashboardScope, createdAt: { gte: new Date(selectedStart.getTime() - 86400000), lt: selectedStart }, status: { not: "CANCELLED" } }, _sum: { totalAmount: true } }),
    prisma.order.groupBy({ by: ["status"], where: { deletedAt: null, ...dashboardScope, createdAt: { gte: selectedStart, lt: selectedEnd } }, _count: { _all: true }, _sum: { totalAmount: true } }),
    prisma.order.aggregate({ where: { deletedAt: null, ...dashboardScope, createdAt: { gte: selectedStart, lt: selectedEnd } }, _count: { _all: true }, _sum: { totalAmount: true }, _avg: { totalAmount: true } }),
  ]);
  const byPayment = Object.fromEntries(paymentGroups.map((g) => [g.paymentStatus, { count: g._count._all, amount: Number(g._sum.totalAmount ?? 0) }]));
  const statusGroups = summaryRows.map((row) => ({ status: row.status, _count: { _all: Number(row.count) }, _sum: { totalAmount: Number(row.amount ?? 0) } }));
  const sumField = (field: "count" | "amount" | "paidCount" | "paidAmount" | "codCount" | "codAmount" | "pendingRevenueCount" | "pendingRevenueAmount") => summaryRows.reduce((total, row) => total + Number(row[field] ?? 0), 0);
  const allRevenue = { _count: { _all: sumField("count") }, _sum: { totalAmount: sumField("amount") }, _avg: { totalAmount: sumField("amount") / Math.max(1, sumField("count")) } };
  const pendingSummary = summaryRows.find((row) => row.status === "PENDING");
  const pendingStats = { _count: { _all: Number(pendingSummary?.count ?? 0) }, _sum: { totalAmount: Number(pendingSummary?.amount ?? 0) } };
  const codOutstanding = { _count: { _all: sumField("codCount") }, _sum: { totalAmount: sumField("codAmount") } };
  const paidOrders = { _count: { _all: sumField("paidCount") }, _sum: { totalAmount: sumField("paidAmount") } };
  const pendingRevenue = { _count: { _all: sumField("pendingRevenueCount") }, _sum: { totalAmount: sumField("pendingRevenueAmount") } };
  const selectedStatusCounts = Object.fromEntries(selectedStatusGroups.map((g) => [g.status, g._count._all]));
  const selectedStatusAmounts = Object.fromEntries(selectedStatusGroups.map((g) => [g.status, Number(g._sum.totalAmount ?? 0)]));
  const allTimeStatusCounts = Object.fromEntries(statusGroups.map((g) => [g.status, { count: g._count._all, amount: Number(g._sum.totalAmount ?? 0) }]));
  const [incompleteCheckout, todoConfirmed, todoHold] = await Promise.all([
    prisma.abandonedCheckout.aggregate({ where: { convertedAt: null, updatedAt: { gte: selectedStart, lt: selectedEnd } }, _count: { _all: true }, _sum: { total: true } }),
    prisma.order.aggregate({ where: { deletedAt: null, ...dashboardScope, status: "CONFIRMED", courierTrackingId: null }, _count: { _all: true }, _sum: { totalAmount: true } }),
    prisma.order.aggregate({ where: { deletedAt: null, ...dashboardScope, status: "HOLD", followUpAt: { not: null, lt: dhakaTomorrow } }, _count: { _all: true }, _sum: { totalAmount: true } }),
  ]);
  const todoPending = pendingStats, todoCod = codOutstanding;
  const [todoOldPending, todoIncomplete] = await Promise.all([
    prisma.order.aggregate({ where: { deletedAt: null, ...dashboardScope, status: "PENDING", createdAt: { lt: twoDaysAgo } }, _count: { _all: true }, _sum: { totalAmount: true } }),
    prisma.abandonedCheckout.aggregate({ where: { convertedAt: null, updatedAt: { gte: dhakaToday, lt: dhakaTomorrow } }, _count: { _all: true }, _sum: { total: true } }),
  ]);
  const priorDayStart = new Date(selectedStart); priorDayStart.setDate(priorDayStart.getDate() - 1);
  const yesterdayNonCancelled = await prisma.order.count({ where: { deletedAt: null, ...dashboardScope, createdAt: { gte: priorDayStart, lt: selectedStart }, status: { not: "CANCELLED" } } });
  const courierNames: Record<string, string> = { steadfast: "Steadfast", pathao: "Pathao", redx: "RedX", carrybee: "CarryBee", "unknown courier": "Unknown courier" };
  const courierStatsByKey = new Map<string, { key: string; name: string; total: number; pending: number; delivered: number; partialDelivered: number; holdReview: number; cancelledReturned: number; other: number; paid: number; totalAmount: number; pendingAmount: number; deliveredAmount: number; paidAmount: number }>();
  for (const row of courierRows) {
    const key = row.courierKey || "unknown courier";
    const stat = courierStatsByKey.get(key) ?? { key, name: courierNames[key] ?? row.courierName, total: 0, pending: 0, delivered: 0, partialDelivered: 0, holdReview: 0, cancelledReturned: 0, other: 0, paid: 0, totalAmount: 0, pendingAmount: 0, deliveredAmount: 0, paidAmount: 0 };
    const count = Number(row.count);
    const amount = Number(row.amount ?? 0);
    const courierStatus = (row.courierStatus || "").trim().toLowerCase().replaceAll("-", "_").replaceAll(" ", "_");
    stat.total += count;
    stat.totalAmount += amount;
    if (row.paymentStatus === "PAID") { stat.paid += count; stat.paidAmount += amount; }
    if (courierStatus === "delivered" || courierStatus === "paid") { stat.delivered += count; stat.deliveredAmount += amount; }
    else if (courierStatus.includes("partial")) { stat.partialDelivered += count; stat.deliveredAmount += amount; }
    else if (courierStatus.includes("cancel") || courierStatus.includes("return")) stat.cancelledReturned += count;
    else if (courierStatus === "hold" || courierStatus === "in_review" || courierStatus === "agent_hold" || courierStatus.includes("on_hold")) stat.holdReview += count;
    else if (["pending", "unknown_approval_pending", "pickup_requested", "pickup_pending", "picked_up", "in_transit", "assigned_for_delivery", "out_for_delivery", "processing", "received_at_hub", "ready_for_delivery", "delivery_in_progress", "agent_area_change", "created", "pickup_requested", "assigned_for_pickup", "picked", "pickup_failed", "at_the_sorting_hub", "on_the_way_to_central_warehouse", "at_central_warehouse", "received_at_last_mile_hub", "delivery_failed", "exchange"].includes(courierStatus) || courierStatus.includes("transit") || courierStatus.includes("pickup")) { stat.pending += count; stat.pendingAmount += amount; }
    else if (courierStatus) stat.other += count;
    else if (row.status === "DELIVERED") { stat.delivered += count; stat.deliveredAmount += amount; }
    else if (row.status === "CANCELLED") stat.cancelledReturned += count;
    else if (row.status === "IN_COURIER" || row.status === "SHIPPED") { stat.pending += count; stat.pendingAmount += amount; }
    else if (row.status === "HOLD") stat.holdReview += count;
    else stat.other += count;
    courierStatsByKey.set(key, stat);
  }
  const courierStats = [...courierStatsByKey.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  const dashboard = { products: productCount, customers, pendingReviews, recentOrders, lowStock, statusCounts: Object.fromEntries(statusGroups.map((g) => [g.status, g._count._all])), payment: byPayment,
    totalOrders: allRevenue._count._all, totalOrderAmount: Number(allRevenue._sum.totalAmount ?? 0), averageOrderValue: Number(allRevenue._avg.totalAmount ?? 0), today: { count: todayStats._count._all, gross: Number(todayStats._sum.totalAmount ?? 0) }, yesterday: { count: yesterdayStats._count._all, gross: Number(yesterdayStats._sum.totalAmount ?? 0) }, pending: { count: pendingStats._count._all, amount: Number(pendingStats._sum.totalAmount ?? 0) }, codOutstanding: { count: codOutstanding._count._all, amount: Number(codOutstanding._sum.totalAmount ?? 0) },
    selectedDate: requestedDate ?? today.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }), selectedOrders: selectedOrders.map(withOrderSource), selectedCheckouts, selectedStatusCounts, selectedStatusAmounts, selectedDateTotal: { count: selectedDateTotals._count._all, amount: Number(selectedDateTotals._sum.totalAmount ?? 0), average: Number(selectedDateTotals._avg.totalAmount ?? 0) }, yesterdayNonCancelled, priorDayAmount: Number(priorDayTotals._sum.totalAmount ?? 0),
    allTimeStatusCounts, incompleteCheckout: { count: incompleteCheckout._count._all, amount: Number(incompleteCheckout._sum.total ?? 0) }, pendingRevenue: { count: pendingRevenue._count._all, amount: Number(pendingRevenue._sum.totalAmount ?? 0) },
    paidOrders: { count: paidOrders._count._all, amount: Number(paidOrders._sum.totalAmount ?? 0) },
    todayTodo: { pending: { count: todoPending._count._all, amount: Number(todoPending._sum.totalAmount ?? 0) }, confirmed: { count: todoConfirmed._count._all, amount: Number(todoConfirmed._sum.totalAmount ?? 0) }, hold: { count: todoHold._count._all, amount: Number(todoHold._sum.totalAmount ?? 0) }, cod: { count: todoCod._count._all, amount: Number(todoCod._sum.totalAmount ?? 0) }, oldPending: { count: todoOldPending._count._all, amount: Number(todoOldPending._sum.totalAmount ?? 0) }, incomplete: { count: todoIncomplete._count._all, amount: Number(todoIncomplete._sum.total ?? 0) } },
    courierStats, alerts: { oldPending, deliveredUnpaid, confirmedUnsent }, salesTrend: trendRows.map((r) => ({ day: r.day, gross: Number(r.gross ?? 0), paid: Number(r.paid ?? 0) })), hotProducts: [], repeatCustomers: [] };
  for (const [key, entry] of dashboardAggregateCache) if (entry.expiresAt <= Date.now()) dashboardAggregateCache.delete(key);
  while (dashboardAggregateCache.size >= 200) dashboardAggregateCache.delete(dashboardAggregateCache.keys().next().value!);
  dashboardAggregateCache.set(cacheKey, { value: dashboard, expiresAt: Date.now() + 30_000 });
  res.json(dashboard);
});

app.get("/api/admin/dashboard/insights", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) + "T00:00:00+06:00");
  const from = new Date(today.getTime() - 29 * 86400000);
  const scopedCategories = req.user?.role === "STAFF" && Array.isArray(req.user.allowedCategories) ? req.user.allowedCategories.filter((id): id is string => typeof id === "string") : [];
  const rawCategoryFilter = scopedCategories.length ? Prisma.sql` AND EXISTS (SELECT 1 FROM OrderCategory oc WHERE oc.orderId = o.id AND oc.categoryId IN (${Prisma.join(scopedCategories)}))` : Prisma.empty;
  const [hotProducts, repeatCustomers] = await Promise.all([
    prisma.$queryRaw<Array<{ name: string; qty: unknown }>>`WITH RECURSIVE item_index (n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM item_index WHERE n < 49) SELECT JSON_UNQUOTE(JSON_EXTRACT(o.orderItems, CONCAT('$[', item_index.n, '].name'))) AS name, SUM(CAST(JSON_UNQUOTE(JSON_EXTRACT(o.orderItems, CONCAT('$[', item_index.n, '].qty'))) AS UNSIGNED)) AS qty FROM \`Order\` o JOIN item_index ON item_index.n < JSON_LENGTH(o.orderItems) WHERE o.deletedAt IS NULL AND o.status <> 'CANCELLED' AND o.createdAt >= ${from} AND o.createdAt < ${new Date(today.getTime() + 86400000)}${rawCategoryFilter} GROUP BY name ORDER BY qty DESC LIMIT 5`,
    prisma.$queryRaw<Array<{ name: string; phone: string; count: bigint }>>`SELECT MAX(o.customerName) AS name, o.customerPhone AS phone, COUNT(*) AS count FROM \`Order\` o WHERE o.deletedAt IS NULL AND o.status <> 'CANCELLED' AND o.customerPhone IS NOT NULL AND o.createdAt >= ${from} AND o.createdAt < ${new Date(today.getTime() + 86400000)}${rawCategoryFilter} GROUP BY o.customerPhone HAVING COUNT(*) > 1 ORDER BY count DESC LIMIT 5`,
  ]);
  res.json({ hotProducts: hotProducts.map((row) => [row.name, Number(row.qty)]), repeatCustomers: repeatCustomers.map((row) => ({ name: row.name ?? "Guest", count: Number(row.count) })) });
});

app.get("/api/admin/dashboard/list", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const metric = typeof req.query.metric === "string" ? req.query.metric : "";
  const date = (value: unknown) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00+06:00`) : null;
  const from = date(req.query.from), toDate = date(req.query.to), to = toDate ? new Date(toDate.getTime() + 86400000) : null;
  const dayStart = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) + "T00:00:00+06:00");
  const dayEnd = new Date(dayStart.getTime() + 86400000);
  const todoMetrics: Record<string, Prisma.OrderWhereInput> = {
    TODO_PENDING: { status: "PENDING" },
    TODO_CONFIRMED: { status: "CONFIRMED", courierTrackingId: null },
    TODO_HOLD: { status: "HOLD", followUpAt: { not: null, lt: dayEnd } },
    TODO_COD: { status: "DELIVERED", paymentMethod: "COD", paymentStatus: { not: "PAID" } },
    TODO_OLD_PENDING: { status: "PENDING", createdAt: { lt: new Date(dayStart.getTime() - 2 * 86400000) } },
  };
  if (metric === "TODO_INCOMPLETE") {
    const where = { convertedAt: null, updatedAt: { gte: dayStart, lt: dayEnd } };
    const [aggregate, checkouts] = await Promise.all([prisma.abandonedCheckout.aggregate({ where, _count: { _all: true }, _sum: { total: true } }), prisma.abandonedCheckout.findMany({ where, orderBy: { updatedAt: "desc" }, take: 200 })]);
    return res.json({ count: aggregate._count._all, amount: Number(aggregate._sum.total ?? 0), checkouts });
  }
  if (todoMetrics[metric]) {
    const where: Prisma.OrderWhereInput = { deletedAt: null, ...visibleOrderWhere(req.user), ...todoMetrics[metric] };
    const [aggregate, items] = await Promise.all([prisma.order.aggregate({ where, _count: { _all: true }, _sum: { totalAmount: true } }), prisma.order.findMany({ where, orderBy: { createdAt: "desc" }, take: 200, select: { id: true, status: true, paymentStatus: true, totalAmount: true, createdAt: true, customerId: true, shippingDetails: true, orderItems: true, courierName: true, courierTrackingId: true, followUpAt: true } })]);
    const visible = req.user?.role === "ADMIN" ? items : items.filter((order) => staffCanAccessOrderItems(req.user!, order.orderItems));
    return res.json({ count: aggregate._count._all, amount: Number(aggregate._sum.totalAmount ?? 0), items: visible });
  }
  if (metric === "INCOMPLETE") {
    const where = { convertedAt: null, ...(from || to ? { updatedAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}) };
    const [aggregate, items] = await Promise.all([prisma.abandonedCheckout.aggregate({ where, _count: { _all: true }, _sum: { total: true } }), prisma.abandonedCheckout.findMany({ where, orderBy: { updatedAt: "desc" } })]);
    return res.json({ count: aggregate._count._all, amount: Number(aggregate._sum.total ?? 0), checkouts: items });
  }
  if (metric === "PRODUCTS") {
    const [aggregate, products] = await Promise.all([
      prisma.product.aggregate({ where: { deletedAt: null }, _count: { _all: true }, _sum: { price: true } }),
      prisma.product.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, sku: true, price: true, stock: true, isActive: true } }),
    ]);
    return res.json({ count: aggregate._count._all, amount: Number(aggregate._sum.price ?? 0), products });
  }
  const known = ["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED", "YESTERDAY", "SELECTED_TOTAL", "TOTAL", "PAID", "ALL_CANCELLED"];
  if (!known.includes(metric)) return res.status(400).json({ error: "Invalid dashboard metric" });
  const where: Prisma.OrderWhereInput = { deletedAt: null, ...visibleOrderWhere(req.user), ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}) };
  if (["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"].includes(metric)) where.status = metric as Prisma.OrderWhereInput["status"];
  if (metric === "PAID") where.paymentStatus = "PAID";
  if (metric === "ALL_CANCELLED") where.status = "CANCELLED";
  if (metric === "YESTERDAY") where.status = { not: "CANCELLED" };
  const [aggregate, rows] = await Promise.all([prisma.order.aggregate({ where, _count: { _all: true }, _sum: { totalAmount: true } }), prisma.order.findMany({ where, orderBy: { createdAt: "desc" }, take: 200, select: { id: true, status: true, paymentStatus: true, totalAmount: true, createdAt: true, customerId: true, shippingDetails: true, orderItems: true, courierName: true, courierTrackingId: true, followUpAt: true } })]);
  const items = req.user?.role === "ADMIN" ? rows : rows.filter((order) => staffCanAccessOrderItems(req.user!, order.orderItems));
  res.json({ count: aggregate._count._all, amount: Number(aggregate._sum.totalAmount ?? 0), items });
});

app.get("/api/admin/products", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(60, Math.max(10, Number(req.query.limit) || 40));
  const q = String(req.query.q ?? "").trim();
  const where: Prisma.ProductWhereInput = { deletedAt: null, ...(q ? { OR: [{ name: { contains: q } }, { sku: { contains: q } }] } : {}) };
  const [items, total] = await Promise.all([prisma.product.findMany({
      include: {
        category: { select: { name: true } },
        categoryLinks: { select: { categoryId: true } },
        imagesDetails: { orderBy: { sortOrder: "asc" } },
        attributes: { include: { values: true } },
        variations: { include: { attributes: true }, orderBy: { createdAt: "asc" } },
      },
      where,
      orderBy: { updatedAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }), prisma.product.count({ where })]);
  res.json({ items, total, page, limit, hasMore: page * limit < total });
});

app.get("/api/admin/search", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const query = String(req.query.q ?? "").trim().slice(0, 100);
  if (query.length < 2) return res.json({ items: [] });
  const contains = { contains: query };
  const staffType = req.user?.role === "STAFF" ? req.user.staffType : null;
  const canSearchProducts = req.user?.role === "ADMIN" || !staffType || staffType === "PRODUCT_MANAGER";
  const canSearchOrders = req.user?.role === "ADMIN" || !staffType || staffType === "ORDER_MANAGER";
  const orderTokens = orderNameSearchTokens(query);
  const phoneLastFour = orderPhoneLastFourToken(query);
  const [products, customers, orders] = await Promise.all([
    canSearchProducts ? prisma.product.findMany({ where: { deletedAt: null, OR: [{ name: contains }, { sku: contains }] }, select: { id: true, name: true, sku: true }, orderBy: { updatedAt: "desc" }, take: 6 }) : Promise.resolve([]),
    req.user?.role === "ADMIN" || !staffType ? prisma.user.findMany({ where: { role: "CUSTOMER", OR: [{ name: contains }, { phone: contains }, { email: contains }] }, select: { id: true, name: true, phone: true, email: true }, orderBy: { createdAt: "desc" }, take: 6 }) : Promise.resolve([]),
    canSearchOrders ? prisma.order.findMany({ where: { deletedAt: null, ...visibleOrderWhere(req.user), OR: [
      { id: { startsWith: query } }, { customerName: { startsWith: query } }, { customerPhone: { startsWith: query } },
      ...(orderTokens.length ? [{ AND: orderTokens.map((token) => ({ searchTokens: { some: { token } } })) }] : []),
      ...(phoneLastFour ? [{ searchTokens: { some: { token: phoneLastFour } } }] : []),
    ] }, select: { id: true, customerId: true, shippingDetails: true, orderItems: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 100 }) : Promise.resolve([]),
  ]);
  const orderItems = orders.filter((order) => {
    const details = order.shippingDetails as Record<string, unknown> | null;
    return req.user?.role !== "STAFF" || staffCanAccessOrderItems(req.user, order.orderItems);
  }).slice(0, 6).map((order) => {
    const details = order.shippingDetails as Record<string, unknown> | null;
    return { type: "order", id: order.id, title: String(details?.name ?? "Order"), subtitle: `#${order.id} · ${String(details?.phone ?? "")}` };
  });
  res.json({ items: [
    ...orderItems,
    ...products.map((product) => ({ type: "product", id: product.id, title: product.name, subtitle: `SKU: ${product.sku || "—"}` })),
    ...customers.map((customer) => ({ type: "customer", id: customer.id, title: customer.name, subtitle: `${customer.phone || ""}${customer.email ? ` · ${customer.email}` : ""}` })),
  ].slice(0, 18) });
});

app.patch("/api/admin/products/:id", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const id = String(req.params.id);
  const prior = await prisma.product.findFirst({ where: { id, deletedAt: null } });
  if (!prior) return res.status(404).json({ error: "Product not found" });
  const data = z
    .object({
      name: z.string().min(2).optional(),
      slug: z.string().min(1).optional(),
      categoryId: z.string().optional(),
      categoryIds: z.array(z.string().min(1)).min(1).optional(),
      price: z.number().nonnegative().optional(),
      salePrice: z.number().nonnegative().nullable().optional(),
      weight: z.number().nonnegative().nullable().optional(),
      description: z.string().min(10).optional(),
      longDescription: z.string().nullable().optional(),
      seoTitle: z.string().max(200).nullable().optional(),
      seoDescription: z.string().max(500).nullable().optional(),
      stock: z.number().int().nonnegative().optional(),
      manageStock: z.boolean().optional(),
      isActive: z.boolean().optional(),
      showOnHome: z.boolean().optional(),
      productType: z.enum(["SIMPLE", "VARIABLE"]).optional(),
      sku: z.string().trim().max(100).nullable().optional(),
      defaultVariationId: z.string().nullable().optional(),
      images: z.array(z.string().url().or(z.string().regex(/^\//))).optional(),
      imageDetails: z.array(z.object({ url: z.string(), altText: z.string().nullable().optional(), title: z.string().nullable().optional(), sortOrder: z.number().int().nonnegative().optional(), isFeatured: z.boolean().optional() })).optional(),
      attributes: z.array(attributeSchema).optional(),
      variations: z.array(variationSchema).optional(),
      productAttributes: z.unknown().optional(),
      variants: z.unknown().optional(),
      variationImages: z.unknown().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid product update", details: data.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });

  const { imageDetails, images, variationImages, attributes, variations, defaultVariationId, categoryId, categoryIds, ...rest } = data.data;

  if (rest.sku === null) rest.sku = undefined;
  if (rest.slug) rest.slug = await uniqueProductSlug(rest.slug, id);
  const selectedCategoryIds = categoryIds?.length ? [...new Set(categoryIds)] : categoryId ? [categoryId] : undefined;
  if (categoryIds !== undefined && !selectedCategoryIds?.length) return res.status(400).json({ error: "Select at least one category" });
  const categoryUpdates = selectedCategoryIds ? {
    category: { connect: { id: selectedCategoryIds[0] } },
    categoryLinks: { deleteMany: {}, create: selectedCategoryIds.map((categoryId) => ({ category: { connect: { id: categoryId } } })) },
  } : {};

  if (variations !== undefined && attributes !== undefined) {
    await replaceProductVariations(id, attributes, variations, rest.sku || undefined);
  } else if (defaultVariationId !== undefined) {
    await prisma.product.update({ where: { id }, data: { defaultVariationId: defaultVariationId || null } });
  } else if (rest.productType === "SIMPLE") {
    const existingVariations = await prisma.productVariation.count({ where: { productId: id } });
    if (existingVariations) {
      await prisma.$transaction([
        prisma.productVariation.deleteMany({ where: { productId: id } }),
        prisma.productAttribute.deleteMany({ where: { productId: id } }),
        prisma.product.update({ where: { id }, data: { defaultVariationId: null } }),
      ]);
    }
  }

  if (imageDetails && imageDetails.length) {
    const sorted = [...imageDetails].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    const hasFeatured = sorted.some((i) => i.isFeatured);
    const normalized = sorted.map((i, index) => ({ url: i.url, altText: i.altText ?? null, title: i.title ?? null, sortOrder: index, isFeatured: !hasFeatured ? index === 0 : Boolean(i.isFeatured) }));
    const updated = await prisma.$transaction([
        prisma.productImage.deleteMany({ where: { productId: id } }),
        prisma.product.update({
          where: { id },
          data: {
            ...(rest as object),
            ...categoryUpdates,
            images: normalized.filter((i) => i.isFeatured).concat(normalized.filter((i) => !i.isFeatured)).map((i) => i.url) as unknown as Prisma.InputJsonValue,
            ...(variationImages !== undefined ? { variationImages: variationImages as Prisma.InputJsonValue } : {}),
            imagesDetails: { create: normalized },
          },
        }),
      ]);
    await recordActivity(req, "UPDATE", "Product", id, prior, updated);
    res.json(updated);
    return;
  }

  const updated = await prisma.product.update({
      where: { id },
      data: {
        ...(rest as object),
        ...categoryUpdates,
        ...(images ? { images: images as unknown as Prisma.InputJsonValue } : {}),
        ...(variationImages !== undefined ? { variationImages: variationImages as Prisma.InputJsonValue } : {}),
      },
    });
  await recordActivity(req, "UPDATE", "Product", id, prior, updated);
  res.json(updated);
});

app.delete("/api/admin/products/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const id = String(req.params.id);
  const prior = await prisma.product.findFirst({ where: { id, deletedAt: null } });
  if (!prior) return res.status(404).json({ error: "Product not found" });
  const deletedAt = new Date();
  await prisma.product.update({ where: { id }, data: { deletedAt } });
  await recordActivity(req, "SOFT_DELETE", "Product", id, prior, { deletedAt });
  res.json({ deleted: true, deletedAt });
});

app.get("/api/admin/products/archived", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  res.json(await prisma.product.findMany({ where: { deletedAt: { not: null } }, select: { id: true, name: true, slug: true, deletedAt: true }, orderBy: { deletedAt: "desc" }, take: 100 }));
});

app.post("/api/admin/products/:id/restore", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const id = String(req.params.id);
  const prior = await prisma.product.findFirst({ where: { id, deletedAt: { not: null } }, select: { id: true, name: true, deletedAt: true } });
  if (!prior) return res.status(404).json({ error: "Archived product not found" });
  const result = await prisma.product.updateMany({ where: { id, deletedAt: { not: null } }, data: { deletedAt: null } });
  if (!result.count) return res.status(409).json({ error: "Product was changed by another admin" });
  await recordActivity(req, "RESTORE", "Product", id, prior, { deletedAt: null });
  res.json({ restored: true });
});

app.get("/api/admin/categories", requireAuth, requireRole("ADMIN", "STAFF"), async (_req, res) => {
  const categories = await prisma.category.findMany({
    include: {
      _count: { select: { products: { where: { deletedAt: null } }, productLinks: { where: { product: { deletedAt: null } } } } },
      subCategories: { orderBy: { name: "asc" }, include: { _count: { select: { products: { where: { deletedAt: null } }, productLinks: { where: { product: { deletedAt: null } } } } } } },
    },
    orderBy: { name: "asc" },
  });
  res.json(categories.map((category) => ({
    ...category,
    _count: { ...category._count, products: category._count.productLinks },
    subCategories: category.subCategories.map((sub) => ({ ...sub, _count: { ...sub._count, products: sub._count.productLinks } })),
  })));
});

app.get("/api/admin/reports/orders-by-source", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const parsed = z.object({ from: z.string().date().optional(), to: z.string().date().optional() }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid report date range" });
  const today = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) + "T00:00:00+06:00");
  const from = parsed.data.from ? new Date(`${parsed.data.from}T00:00:00+06:00`) : new Date(today.getTime() - 29 * 86400000);
  const to = parsed.data.to ? new Date(new Date(`${parsed.data.to}T00:00:00+06:00`).getTime() + 86400000) : new Date(today.getTime() + 86400000);
  if (to <= from || to.getTime() - from.getTime() > 366 * 86400000) return res.status(400).json({ error: "Report range must be between 1 and 366 days" });
  const where: Prisma.OrderWhereInput = { deletedAt: null, createdAt: { gte: from, lt: to } };
  if (req.user?.role === "ADMIN") {
    const [sourceGroups, campaignGroups, legacy, legacyCampaigns] = await Promise.all([
      prisma.order.groupBy({ by: ["source", "status"], where: { ...where, source: { not: null } }, _count: { _all: true }, _sum: { totalAmount: true } }),
      prisma.order.groupBy({ by: ["source", "campaign"], where: { ...where, campaign: { not: null } }, _count: { _all: true }, _sum: { totalAmount: true } }),
      prisma.$queryRaw<Array<{ source: string; status: string; count: bigint; revenue: unknown }>>`SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(shippingDetails, '$._source.source')), 'Unknown') AS source, status, COUNT(*) AS count, SUM(totalAmount) AS revenue FROM \`Order\` WHERE deletedAt IS NULL AND source IS NULL AND createdAt >= ${from} AND createdAt < ${to} GROUP BY source, status`,
      prisma.$queryRaw<Array<{ source: string; campaign: string; count: bigint; revenue: unknown }>>`SELECT COALESCE(JSON_UNQUOTE(JSON_EXTRACT(shippingDetails, '$._source.source')), 'Unknown') AS source, JSON_UNQUOTE(JSON_EXTRACT(shippingDetails, '$._source.campaign')) AS campaign, COUNT(*) AS count, SUM(totalAmount) AS revenue FROM \`Order\` WHERE deletedAt IS NULL AND source IS NULL AND createdAt >= ${from} AND createdAt < ${to} AND JSON_EXTRACT(shippingDetails, '$._source.campaign') IS NOT NULL GROUP BY source, campaign`,
    ]);
    const sources = new Map<string, { source: string; count: number; revenue: number }>();
    for (const row of sourceGroups) {
      const source = row.source ?? "Unknown";
      const agg = sources.get(source) ?? { source, count: 0, revenue: 0 };
      agg.count += row._count._all; agg.revenue += Number(row._sum.totalAmount ?? 0); sources.set(source, agg);
    }
    for (const row of legacy) {
      const source = String(row.source ?? "Unknown");
      const agg = sources.get(source) ?? { source, count: 0, revenue: 0 };
      agg.count += Number(row.count); agg.revenue += Number(row.revenue ?? 0); sources.set(source, agg);
    }
    const campaigns = [
      ...campaignGroups.map((row) => ({ source: row.source ?? "Unknown", campaign: row.campaign!, count: row._count._all, revenue: Number(row._sum.totalAmount ?? 0) })),
      ...legacyCampaigns.map((row) => ({ source: row.source ?? "Unknown", campaign: row.campaign, count: Number(row.count), revenue: Number(row.revenue ?? 0) })),
    ];
    res.json({ from: from.toISOString(), to: new Date(to.getTime() - 1).toISOString(), sourceRows: [...sources.values()].sort((a, b) => b.count - a.count), campaignRows: campaigns.sort((a, b) => b.count - a.count), campaignAvailable: campaigns.length > 0 });
    return;
  }
  const staffIds = req.user?.role === "STAFF" && Array.isArray(req.user.allowedCategories) ? req.user.allowedCategories.filter((id): id is string => typeof id === "string") : [];
  const staffCategoryFilter = staffIds.length ? Prisma.sql` AND EXISTS (SELECT 1 FROM OrderCategory oc WHERE oc.orderId = o.id AND oc.categoryId IN (${Prisma.join(staffIds)}))` : Prisma.empty;
  const [sourceGroups, campaignGroups] = await Promise.all([
    prisma.$queryRaw<Array<{ source: string; status: string; count: bigint; revenue: unknown }>>`SELECT COALESCE(NULLIF(o.source, ''), JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$._source.source')), 'Unknown') AS source, o.status, COUNT(*) AS count, SUM(o.totalAmount) AS revenue FROM \`Order\` o WHERE o.deletedAt IS NULL AND o.createdAt >= ${from} AND o.createdAt < ${to}${staffCategoryFilter} GROUP BY source, o.status`,
    prisma.$queryRaw<Array<{ source: string; campaign: string; count: bigint; revenue: unknown }>>`SELECT COALESCE(NULLIF(o.source, ''), JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$._source.source')), 'Unknown') AS source, COALESCE(NULLIF(o.campaign, ''), JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$._source.campaign'))) AS campaign, COUNT(*) AS count, SUM(o.totalAmount) AS revenue FROM \`Order\` o WHERE o.deletedAt IS NULL AND o.createdAt >= ${from} AND o.createdAt < ${to}${staffCategoryFilter} AND COALESCE(NULLIF(o.campaign, ''), JSON_UNQUOTE(JSON_EXTRACT(o.shippingDetails, '$._source.campaign'))) IS NOT NULL GROUP BY source, campaign`,
  ]);
  const sourceRows = new Map<string, { source: string; count: number; revenue: number }>();
  for (const row of sourceGroups) { const source = row.source || "Unknown"; const agg = sourceRows.get(source) ?? { source, count: 0, revenue: 0 }; agg.count += Number(row.count); agg.revenue += Number(row.revenue ?? 0); sourceRows.set(source, agg); }
  const campaignRows = campaignGroups.map((row) => ({ source: row.source || "Unknown", campaign: row.campaign, count: Number(row.count), revenue: Number(row.revenue ?? 0) }));
  res.json({ from: from.toISOString(), to: new Date(to.getTime() - 1).toISOString(), sourceRows: [...sourceRows.values()].sort((a, b) => b.count - a.count), campaignRows: campaignRows.sort((a, b) => b.count - a.count), campaignAvailable: campaignRows.length > 0 });
});

app.get("/api/admin/orders", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), restrictStaffOrderView, async (req, res) => {
  const query = z.object({
    q: z.string().trim().max(120).optional(),
    status: z.enum(["PENDING", "CONFIRMED", "HOLD", "IN_COURIER", "DELIVERED", "CANCELLED"]).optional(),
    paid: z.enum(["true", "false"]).optional(),
    source: z.string().trim().max(100).optional(),
    from: z.string().date().optional(),
    to: z.string().date().optional(),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }).safeParse(req.query);
  if (!query.success) return res.status(400).json({ error: "Invalid order list filters" });
  const { q, status, paid, source, from, to, page, limit } = query.data;
  const nameTokens = q ? orderNameSearchTokens(q) : [];
  const phoneToken = q ? orderPhoneLastFourToken(q) : undefined;
  const [nameCandidateIds, phoneCandidateIds] = await Promise.all([
    nameTokens.length ? prisma.$queryRaw<Array<{ orderId: string }>>`SELECT ost.orderId FROM OrderSearchToken ost INNER JOIN \`Order\` o ON o.id = ost.orderId WHERE o.deletedAt IS NULL AND ost.token IN (${Prisma.join(nameTokens)}) GROUP BY ost.orderId HAVING COUNT(DISTINCT ost.token) = ${nameTokens.length}` : Promise.resolve([] as Array<{ orderId: string }>),
    phoneToken ? prisma.$queryRaw<Array<{ orderId: string }>>`SELECT ost.orderId FROM OrderSearchToken ost INNER JOIN \`Order\` o ON o.id = ost.orderId WHERE o.deletedAt IS NULL AND ost.token = ${phoneToken} GROUP BY ost.orderId` : Promise.resolve([] as Array<{ orderId: string }>),
  ]);
  const searchCandidateIds = [...new Set([...nameCandidateIds, ...phoneCandidateIds].map((row) => row.orderId))];
  const dateFilter: Prisma.DateTimeFilter = {};
  if (from) dateFilter.gte = new Date(`${from}T00:00:00+06:00`);
  if (to) dateFilter.lt = new Date(new Date(`${to}T00:00:00+06:00`).getTime() + 86400000);
  const summaryWhere: Prisma.OrderWhereInput = {
    deletedAt: null,
    AND: [visibleOrderWhere(req.user)],
    ...(source ? { source } : {}),
    ...(from || to ? { createdAt: dateFilter } : {}),
  };
  const baseWhere: Prisma.OrderWhereInput = {
    ...summaryWhere,
    ...(q ? { OR: [
      { id: { startsWith: q } },
      { customerName: { startsWith: q } },
      { customerPhone: { startsWith: q } },
      ...(searchCandidateIds.length ? [{ id: { in: searchCandidateIds } }] : []),
    ] } : {}),
  };
  const where: Prisma.OrderWhereInput = { ...baseWhere, ...(status ? { status: status === "IN_COURIER" ? { in: ["IN_COURIER", "SHIPPED"] } : status } : {}), ...(paid ? { paymentStatus: paid === "true" ? "PAID" : { not: "PAID" } } : {}) };
  const bdNow = new Date(Date.now() + 6 * 60 * 60 * 1000); bdNow.setUTCHours(0, 0, 0, 0);
  const bdTodayStart = new Date(bdNow.getTime() - 6 * 60 * 60 * 1000);
  const [total, items, statusRows, paidCount, todayCount] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * limit, take: limit }),
    prisma.order.groupBy({ by: ["status"], where: summaryWhere, _count: { _all: true } }),
    prisma.order.count({ where: { ...summaryWhere, paymentStatus: "PAID" } }),
    prisma.order.count({ where: { ...summaryWhere, createdAt: { gte: bdTodayStart, lt: new Date(bdTodayStart.getTime() + 86400000) } } }),
  ]);
  const phoneSet = [...new Set(items.map((order) => order.customerPhone).filter((phone): phone is string => Boolean(phone)))];
  const riskTargets = items.filter((order) => order.customerPhone).map((order) => Prisma.sql`SELECT ${order.id} AS orderId, ${order.customerPhone} AS phone, ${order.createdAt} AS beforeAt`);
  const riskQuery = riskTargets.length
    ? prisma.$queryRaw<Array<{ orderId: string; count: bigint }>>(Prisma.sql`SELECT targets.orderId, COUNT(prior.id) AS count FROM (${Prisma.join(riskTargets, " UNION ALL ")}) targets LEFT JOIN \`Order\` prior ON prior.customerPhone = targets.phone AND prior.deletedAt IS NULL AND prior.createdAt < targets.beforeAt AND (prior.status = 'CANCELLED' OR LOWER(JSON_UNQUOTE(JSON_EXTRACT(prior.shippingDetails, '$.sfStatus'))) LIKE '%returned%') GROUP BY targets.orderId`)
    : Promise.resolve([] as Array<{ orderId: string; count: bigint }>);
  const [duplicateGroups, riskGroups] = await Promise.all([
    phoneSet.length ? prisma.$queryRaw<Array<{ phone: string; day: string; count: bigint }>>`SELECT customerPhone AS phone, DATE_FORMAT(DATE_ADD(createdAt, INTERVAL 6 HOUR), '%Y-%m-%d') AS day, COUNT(*) AS count FROM \`Order\` WHERE deletedAt IS NULL AND customerPhone IN (${Prisma.join(phoneSet)}) GROUP BY customerPhone, DATE(DATE_ADD(createdAt, INTERVAL 6 HOUR))` : Promise.resolve([] as Array<{ phone: string; day: string; count: bigint }>),
    riskQuery,
  ]);
  const flags = items.map((order) => {
    const phone = String((order.shippingDetails as Record<string, unknown> | null)?.phone ?? "").trim();
    if (!phone) return [order.id, { duplicateCount: 0, riskCount: 0 }] as const;
    const dhakaDay = new Date(order.createdAt.getTime() + 6 * 60 * 60 * 1000); dhakaDay.setUTCHours(0, 0, 0, 0);
    const dayStart = new Date(dhakaDay.getTime() - 6 * 60 * 60 * 1000);
    const day = new Date(dayStart.getTime() + 6 * 60 * 60 * 1000);
    const duplicateCount = Math.max(0, Number(duplicateGroups.find((row) => row.phone === phone && row.day === day.toISOString().slice(0, 10))?.count ?? 0) - 1);
    const riskCount = Number(riskGroups.find((row) => row.orderId === order.id)?.count ?? 0);
    return [order.id, { duplicateCount, riskCount }] as const;
  });
  const statusCounts = Object.fromEntries(statusRows.map((row) => [row.status, row._count._all]));
  res.json({ items: items.map((order) => ({ ...withOrderSource(order), ...(Object.fromEntries(flags)[order.id] ?? {}) })), total, allCount: Object.values(statusCounts).reduce((sum, count) => sum + Number(count), 0), page, limit, hasMore: page * limit < total, statusCounts, paidCount, todayCount });
});

app.get("/api/admin/orders/export.csv", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const parsed = z.object({ from: z.string().date().optional(), to: z.string().date().optional(), status: z.enum(["PENDING", "HOLD", "CONFIRMED", "PACKED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED", "EXCHANGE"]).optional(), paid: z.enum(["true", "false"]).optional() }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid CSV filters" });
  const { from, to, status } = parsed.data;
  const dayStart = new Date(new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }) + "T00:00:00+06:00");
  const fromDate = from ? new Date(`${from}T00:00:00+06:00`) : new Date(dayStart.getTime() - 29 * 86400000);
  const toDate = to ? new Date(new Date(`${to}T00:00:00+06:00`).getTime() + 86400000) : new Date(dayStart.getTime() + 86400000);
  if (toDate <= fromDate || toDate.getTime() - fromDate.getTime() > 366 * 86400000) return res.status(400).json({ error: "Export range must be between 1 and 366 days" });
  const where: Prisma.OrderWhereInput = { deletedAt: null, createdAt: { gte: fromDate, lt: toDate }, ...(status ? { status } : {}), ...(parsed.data.paid ? { paymentStatus: parsed.data.paid === "true" ? "PAID" : { not: "PAID" } } : {}) };
  const csvCell = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""').replace(/[\r\n]+/g, " ")}"`;
  const stringify = (row: unknown[]) => `${row.map(csvCell).join(",")}\r\n`;
  const fields = ["Order ID", "Date", "Customer", "Phone", "Address", "Products", "Total", "Payment", "Status", "Courier", "Tracking"];
  res.set({ "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="orders-${new Date().toISOString().slice(0, 10)}.csv"`, "Cache-Control": "no-store" });
  res.write(`\uFEFF${stringify(fields)}`);
  let cursor: string | undefined;
  let exported = 0;
  while (true) {
    const records = await prisma.order.findMany({ where, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 500, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}), select: { id: true, createdAt: true, shippingDetails: true, orderItems: true, totalAmount: true, paymentStatus: true, status: true, courierName: true, courierTrackingId: true } });
    if (!records.length) break;
    cursor = records[records.length - 1].id;
    const chunk = records.map((order) => {
      const shipping = order.shippingDetails as Record<string, unknown>;
      const items = Array.isArray(order.orderItems) ? order.orderItems as Array<Record<string, unknown>> : [];
      const products = items.map((item) => `${String(item.name ?? "Product")} x ${String(item.quantity ?? item.qty ?? 1)}`).join("; ");
      const address = [shipping.address, shipping.district, shipping.division].filter((part) => typeof part === "string" && part.trim()).join(", ");
      return stringify([order.id, order.createdAt.toISOString(), shipping.name, shipping.phone, address, products, Number(order.totalAmount).toFixed(2), order.paymentStatus, order.status, order.courierName, order.courierTrackingId]);
    }).join("");
    if (!res.write(chunk)) await new Promise<void>((resolve) => res.once("drain", resolve));
    exported += records.length;
    if (records.length < 500) break;
  }
  await recordActivity(req, "EXPORT", "Order", undefined, undefined, { count: exported, from: from ?? fromDate.toISOString().slice(0, 10), to: to ?? new Date(toDate.getTime() - 86400000).toISOString().slice(0, 10), status, paid: parsed.data.paid });
  res.end();
});

app.get("/api/admin/activity", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const parsed = z.object({ user: z.string().optional(), type: z.string().max(64).optional(), from: z.string().date().optional(), to: z.string().date().optional(), page: z.coerce.number().int().min(1).default(1) }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: "Invalid activity filters" });
  const { user, type, from, to, page } = parsed.data;
  const where: Prisma.ActivityLogWhereInput = {
    ...(user ? { actorId: user } : {}), ...(type ? { action: type } : {}),
    ...(from || to ? { createdAt: { ...(from ? { gte: new Date(`${from}T00:00:00+06:00`) } : {}), ...(to ? { lt: new Date(new Date(`${to}T00:00:00+06:00`).getTime() + 86400000) } : {}) } } : {}),
  };
  const [items, total, actors] = await Promise.all([
    prisma.activityLog.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * 50, take: 50 }),
    prisma.activityLog.count({ where }),
    prisma.activityLog.findMany({ distinct: ["actorId"], select: { actorId: true, actorName: true, actorEmail: true }, orderBy: { actorName: "asc" } }),
  ]);
  res.json({ items, total, page, pageSize: 50, actors });
});

app.get("/api/admin/abandoned-checkouts", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (_req, res) => {
  const [count, items] = await Promise.all([
    prisma.abandonedCheckout.count({ where: { convertedAt: null } }),
    prisma.abandonedCheckout.findMany({ where: { convertedAt: null }, orderBy: { updatedAt: "desc" }, take: 100 }),
  ]);
  res.json({ count, items });
});

async function softDeleteOrders(ids: string[], actor: { id: string; name: string; email: string }) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.order.findMany({ where: { id: { in: ids }, deletedAt: null }, select: { id: true, status: true, paymentStatus: true, totalAmount: true, courierName: true, courierTrackingId: true } });
    if (!rows.length) return 0;
    const deletedAt = new Date();
    await tx.order.updateMany({ where: { id: { in: rows.map((row) => row.id) }, deletedAt: null }, data: { deletedAt } });
    await tx.orderDeletionAudit.createMany({ data: rows.map((row) => ({ id: randomUUID(), orderId: row.id, actorId: actor.id, action: "SOFT_DELETED", snapshot: { status: row.status, paymentStatus: row.paymentStatus, totalAmount: Number(row.totalAmount), courierName: row.courierName, courierTrackingId: row.courierTrackingId } as Prisma.InputJsonValue, createdAt: deletedAt })) });
    await tx.activityLog.createMany({ data: rows.map((row) => ({ id: randomUUID(), actorId: actor.id, actorName: actor.name, actorEmail: actor.email, action: "SOFT_DELETE", entityType: "Order", entityId: row.id, before: { status: row.status, paymentStatus: row.paymentStatus, totalAmount: Number(row.totalAmount), courierName: row.courierName, courierTrackingId: row.courierTrackingId } as Prisma.InputJsonValue, after: { deletedAt: deletedAt.toISOString() } as Prisma.InputJsonValue, createdAt: deletedAt })) });
    return rows.length;
  });
}

app.get("/api/admin/order-deletion-audit", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  res.json(await prisma.orderDeletionAudit.findMany({ orderBy: { createdAt: "desc" }, take: 200 }));
});

app.get("/api/admin/orders/archived", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  res.json(await prisma.order.findMany({ where: { deletedAt: { not: null } }, orderBy: { deletedAt: "desc" }, take: 100, select: { id: true, status: true, paymentStatus: true, totalAmount: true, deletedAt: true, courierName: true, courierTrackingId: true } }));
});

app.post("/api/admin/orders/:id/restore", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const id = String(req.params.id);
  const restoredAt = new Date();
  const restored = await prisma.$transaction(async (tx) => {
    const result = await tx.order.updateMany({ where: { id, deletedAt: { not: null } }, data: { deletedAt: null } });
    if (!result.count) return false;
    await tx.orderDeletionAudit.create({ data: { id: randomUUID(), orderId: id, actorId: req.user!.id, action: "RESTORED", createdAt: restoredAt } });
    await tx.activityLog.create({ data: { id: randomUUID(), actorId: req.user!.id, actorName: req.user!.name, actorEmail: req.user!.email, action: "RESTORE", entityType: "Order", entityId: id, after: { deletedAt: null }, createdAt: restoredAt } });
    return true;
  });
  if (!restored) return res.status(404).json({ error: "Archived order not found" });
  res.json({ restored: true });
});


// --- Order operations: status transitions + stock restore (audit items 3, 9, 10) ---
const ORDER_TRANSITIONS: Record<string, string[]> = {
  PENDING: ["HOLD", "CONFIRMED", "CANCELLED"],
  HOLD: ["PENDING", "CONFIRMED", "CANCELLED"],
  CONFIRMED: ["HOLD", "PACKED", "IN_COURIER", "CANCELLED"],
  PACKED: ["IN_COURIER", "CANCELLED"],
  IN_COURIER: ["SHIPPED", "DELIVERED", "RETURNED", "EXCHANGE", "CANCELLED"],
  SHIPPED: ["DELIVERED", "RETURNED", "EXCHANGE"],
  DELIVERED: ["RETURNED", "EXCHANGE"],
  RETURNED: ["EXCHANGE"],
  EXCHANGE: ["PACKED", "IN_COURIER", "DELIVERED"],
  CANCELLED: [],
};
async function adjustOrderStock(tx: Prisma.TransactionClient, order: { orderItems: unknown; shippingDetails: unknown }, direction: "restore" | "deduct") {
  const items = Array.isArray(order.orderItems) ? order.orderItems as { productId?: string; variationId?: string; qty?: number }[] : [];
  for (const item of items) {
    if (!item.productId || !item.qty) continue;
    if (item.variationId) {
      await tx.productVariation.updateMany({ where: { id: item.variationId, manageStock: true }, data: { stock: direction === "restore" ? { increment: item.qty } : { decrement: item.qty } } });
    } else {
      await tx.product.updateMany({ where: { id: item.productId, manageStock: true }, data: { stock: direction === "restore" ? { increment: item.qty } : { decrement: item.qty } } });
    }
  }
}
async function applyOrderStatusChange(tx: Prisma.TransactionClient, prior: { id: string; status: string; paymentStatus: string; orderItems: unknown; shippingDetails: unknown }, nextStatus: string | undefined, nextPayment: string | undefined, changedById?: string, enforceTransition = false) {
  if (enforceTransition && nextStatus && nextStatus !== prior.status && !(ORDER_TRANSITIONS[prior.status] ?? []).includes(nextStatus)) {
    throw Object.assign(new Error(`Invalid status change: ${prior.status} -> ${nextStatus}`), { statusCode: 409, code: "INVALID_TRANSITION" });
  }
  const sd = { ...((prior.shippingDetails as Record<string, unknown> | null) ?? {}) };
  let stockRestored = sd._stockRestored === true;
  if (nextStatus && ["CANCELLED", "RETURNED"].includes(nextStatus) && !stockRestored) {
    await adjustOrderStock(tx, prior, "restore"); stockRestored = true;
  } else if (nextStatus && !["CANCELLED", "RETURNED"].includes(nextStatus) && stockRestored && prior.status !== "DELIVERED") {
    await adjustOrderStock(tx, prior, "deduct"); stockRestored = false;
  }
  sd._stockRestored = stockRestored;
  const result = await tx.order.update({ where: { id: prior.id }, data: { ...(nextStatus ? { status: nextStatus as never } : {}), ...(nextPayment ? { paymentStatus: nextPayment as never } : {}), shippingDetails: sd as Prisma.InputJsonValue } });
  if ((nextStatus && prior.status !== result.status) || (nextPayment && prior.paymentStatus !== result.paymentStatus)) {
    await tx.orderStatusHistory.create({ data: { orderId: result.id, fromStatus: prior.status as never, toStatus: result.status, paymentStatus: result.paymentStatus, changedById } });
  }
  return result;
}


app.post("/api/admin/orders/bulk-status", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const parsed = z.object({ ids: z.array(z.string().min(1)).min(1).max(200), status: z.enum(["PENDING", "HOLD", "CONFIRMED", "PACKED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED", "EXCHANGE"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Select 1-200 orders and a valid status" });
  const results: { id: string; ok: boolean; error?: string }[] = [];
  for (const id of parsed.data.ids) {
    try {
      const prior = await prisma.order.findFirst({ where: { id, deletedAt: null } });
      if (!prior) { results.push({ id, ok: false, error: "Order not found" }); continue; }
      if (req.user && !staffCanAccessOrderItems(req.user, prior.orderItems)) { results.push({ id, ok: false, error: "Not authorized" }); continue; }
      await prisma.$transaction((tx) => applyOrderStatusChange(tx, prior, parsed.data.status, undefined, req.user?.id));
      results.push({ id, ok: true });
    } catch (error) { results.push({ id, ok: false, error: (error as Error).message }); }
  }
  res.json({ results, succeeded: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length });
});

app.delete("/api/admin/orders/bulk", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const parsed = z.object({ ids: z.array(z.string().min(1)).min(1).max(500) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Select between 1 and 500 orders" });
  const deleted = await softDeleteOrders(parsed.data.ids, req.user!);
  res.json({ deleted });
});

app.delete("/api/admin/orders/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const deleted = await softDeleteOrders([String(req.params.id)], req.user!);
  if (!deleted) return res.status(404).json({ error: "Order not found" });
  res.json({ deleted });
});

app.patch("/api/admin/orders/:id", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const data = z
    .object({
      status: z.enum(["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"]).optional(),
      paymentStatus: z.enum(["UNPAID", "PAID", "FAILED", "REFUNDED"]).optional(),
      courierName: z.string().max(100).nullable().optional(),
      courierTrackingId: z.string().max(200).nullable().optional(),
      followUpAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid order update" });
  const prior = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!prior) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, prior.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  if (data.data.courierName) {
    const shipping = (prior.shippingDetails as Record<string, unknown> | null) ?? {};
    const rawPhone = String(shipping.phone ?? "").replace(/\D/g, "");
    const localPhone = rawPhone.startsWith("880") ? `0${rawPhone.slice(3)}` : rawPhone;
    if (!/^01[3-9]\d{8}$/.test(localPhone)) return res.status(400).json({ error: "A valid Bangladesh mobile number is required before courier dispatch" });
    if (![shipping.address, shipping.district, shipping.division].some((value) => typeof value === "string" && value.trim())) return res.status(400).json({ error: "A delivery address is required before courier dispatch" });
  }
  let updated;
  try {
    updated = await prisma.$transaction(async (tx) => {
      const result = await applyOrderStatusChange(tx, prior, data.data.status, data.data.paymentStatus, req.user?.id);
      const extra: Prisma.OrderUpdateInput = {};
      if (data.data.courierName !== undefined) extra.courierName = data.data.courierName;
      if (data.data.courierTrackingId !== undefined) extra.courierTrackingId = data.data.courierTrackingId;
      if (data.data.followUpAt) extra.followUpAt = new Date(`${data.data.followUpAt}T00:00:00+06:00`);
      else if (data.data.status && data.data.status !== "HOLD" && data.data.followUpAt === undefined) extra.followUpAt = null;
      return Object.keys(extra).length ? tx.order.update({ where: { id: result.id }, data: extra }) : result;
    });
  } catch (error) {
    const e = error as { statusCode?: number; code?: string; message?: string };
    if (e.statusCode) return res.status(e.statusCode).json({ error: e.message, code: e.code });
    throw error;
  }
  if ((data.data.status && prior.status !== updated.status) || (data.data.paymentStatus && prior.paymentStatus !== updated.paymentStatus)) {
    await recordActivity(req, data.data.paymentStatus === "PAID" && prior.paymentStatus !== "PAID" ? "MARK_PAID" : "STATUS_CHANGE", "Order", updated.id,
      { status: prior.status, paymentStatus: prior.paymentStatus, followUpAt: prior.followUpAt, courierName: prior.courierName, courierTrackingId: prior.courierTrackingId },
      { status: updated.status, paymentStatus: updated.paymentStatus, followUpAt: updated.followUpAt, courierName: updated.courierName, courierTrackingId: updated.courierTrackingId });
  }
  if (data.data.status && prior && prior.status !== data.data.status) {
    const details = (prior.shippingDetails as Record<string, unknown>) ?? {};
    const email = String(details.email ?? "").trim();
    if (email) {
      sendOrderStatusEmail({
        orderId: updated.id,
        customerEmail: email,
        customerName: String(details.name ?? details.fullname ?? ""),
        status: data.data.status,
      }).catch((err) => console.error("order status mail failed:", err.message));
    }
    void sendAdminTrackingPurchase(updated as typeof prior, req).catch(() => console.error("tracking Purchase dispatch failed"));
  }
  res.json({ ...updated, undoSnapshot: { status: prior.status, paymentStatus: prior.paymentStatus, followUpAt: prior.followUpAt, courierName: prior.courierName, courierTrackingId: prior.courierTrackingId } });
});

app.post("/api/admin/orders/:id/undo", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const parsed = z.object({
    expectedStatus: z.enum(["PENDING", "CONFIRMED", "HOLD", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"]),
    expectedPaymentStatus: z.enum(["UNPAID", "PAID", "FAILED", "REFUNDED"]),
    expectedUpdatedAt: z.string().datetime(),
    restoreStatus: z.enum(["PENDING", "CONFIRMED", "HOLD", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"]),
    restorePaymentStatus: z.enum(["UNPAID", "PAID", "FAILED", "REFUNDED"]),
    restoreFollowUpAt: z.string().datetime().nullable().optional(),
    restoreCourierName: z.string().max(100).nullable().optional(),
    restoreCourierTrackingId: z.string().max(200).nullable().optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid undo request" });
  const id = String(req.params.id);
  const prior = await prisma.order.findFirst({ where: { id, deletedAt: null } });
  if (!prior) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, prior.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  const values = parsed.data;
  const result = await prisma.order.updateMany({
    where: { id, deletedAt: null, status: values.expectedStatus, paymentStatus: values.expectedPaymentStatus, updatedAt: new Date(values.expectedUpdatedAt) },
    data: { status: values.restoreStatus, paymentStatus: values.restorePaymentStatus, followUpAt: values.restoreFollowUpAt ? new Date(values.restoreFollowUpAt) : values.restoreStatus === "HOLD" ? prior.followUpAt : null, courierName: values.restoreCourierName ?? null, courierTrackingId: values.restoreCourierTrackingId ?? null },
  });
  if (!result.count) return res.status(409).json({ error: "Order changed since this action; reload before trying again" });
  const restored = await prisma.order.findFirstOrThrow({ where: { id, deletedAt: null } });
  await prisma.orderStatusHistory.create({ data: { orderId: id, fromStatus: values.expectedStatus, toStatus: restored.status, paymentStatus: restored.paymentStatus, changedById: req.user?.id } });
  await recordActivity(req, "UNDO", "Order", id, { status: values.expectedStatus, paymentStatus: values.expectedPaymentStatus }, { status: restored.status, paymentStatus: restored.paymentStatus });
  res.json(restored);
});

app.get("/api/admin/orders/:id/status-history", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, order.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  const history = await prisma.orderStatusHistory.findMany({ where: { orderId: order.id }, orderBy: { createdAt: "asc" } });
  res.json(history.length ? history : [{ id: `legacy-${order.id}`, fromStatus: null, toStatus: order.status, paymentStatus: order.paymentStatus, createdAt: order.createdAt, legacy: true }]);
});


// Pathao Courier API V2: Bearer api_token, one-time refresh_token rotation.
type PathaoCourierConfig = { webhookSecret?: string; enabled?: boolean; mode?: "sandbox" | "live"; apiToken?: string; refreshToken?: string; storeId?: number; defaultWeightKg?: number };
type RedxCourierConfig = { webhookSecret?: string; enabled?: boolean; mode?: "sandbox" | "live"; apiKey?: string; pickupStoreId?: number; defaultWeightGrams?: number; isClosedBox?: boolean };
type CarrybeeCourierConfig = { webhookSecret?: string; enabled?: boolean; mode?: "sandbox" | "live"; clientId?: string; clientSecret?: string; clientContext?: string; storeId?: string; defaultWeightGrams?: number; isClosedBox?: boolean };
type CourierConfigShape = { steadfast?: { enabled?: boolean; apiKey?: string; secretKey?: string; webhookSecret?: string }; pathao?: PathaoCourierConfig; redx?: RedxCourierConfig; carrybee?: CarrybeeCourierConfig };

async function loadCourierConfig(): Promise<CourierConfigShape> {
  const row = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { courierConfig: true } });
  const encrypted = (row?.courierConfig as { encrypted?: string } | null)?.encrypted;
  return encrypted ? (decrypt<CourierConfigShape>(encrypted) ?? {}) : {};
}

function pathaoHost(mode?: string) {
  return mode === "live" ? "https://courier-api.pathao.com" : "https://courier-api-sandbox.pathao.com";
}

function pathaoErrorMessage(body: unknown, status: number) {
  const b = (body ?? {}) as { message?: string; errors?: Record<string, string[] | string> };
  if (b.errors && typeof b.errors === "object") {
    const first = Object.entries(b.errors)[0];
    if (first) return `${first[0]}: ${Array.isArray(first[1]) ? first[1].join(", ") : first[1]}`;
  }
  return b.message || `Pathao error (${status})`;
}

let pathaoRefreshInFlight: Promise<string | null> | null = null;
async function refreshPathaoToken(config: CourierConfigShape): Promise<string | null> {
  const p = config.pathao;
  if (!p?.refreshToken) return null;
  if (!pathaoRefreshInFlight) {
    pathaoRefreshInFlight = (async () => {
      const response = await fetch(`${pathaoHost(p.mode)}/v2/refresh-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ refresh_token: p.refreshToken }),
        signal: AbortSignal.timeout(10000),
      });
      const body = (await response.json().catch(() => ({}))) as { api_token?: string; access_token?: string; refresh_token?: string };
      const apiToken = body.api_token ?? body.access_token;
      if (!response.ok || !apiToken) return null;
      const latest = await loadCourierConfig();
      const merged: CourierConfigShape = { ...latest, pathao: { ...latest.pathao, apiToken, refreshToken: body.refresh_token ?? latest.pathao?.refreshToken } };
      await prisma.storeConfig.update({ where: { id: "store-config-singleton" }, data: { courierConfig: { encrypted: encrypt(merged) } } });
      return apiToken;
    })().finally(() => { pathaoRefreshInFlight = null; });
  }
  return pathaoRefreshInFlight;
}

async function pathaoFetch(path: string, init: { method?: string; body?: unknown } = {}) {
  const config = await loadCourierConfig();
  const p = config.pathao;
  if (!p?.enabled) throw new Error("Pathao is not enabled");
  if (!p.apiToken) throw new Error("Save the Pathao API token first");
  const call = (token: string) => fetch(`${pathaoHost(p.mode)}${path}`, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", Accept: "application/json", Authorization: `Bearer ${token}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15000),
  });
  let response = await call(p.apiToken);
  if (response.status === 401 && p.refreshToken) {
    const fresh = await refreshPathaoToken(config).catch(() => null);
    if (fresh) response = await call(fresh);
  }
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { response, body, mode: p.mode ?? "sandbox" };
}

type PathaoStore = { store_id?: number | string; store_name?: string; is_active?: number | boolean; is_default_store?: boolean };
async function fetchPathaoStores() {
  const { response, body, mode } = await pathaoFetch("/v2/stores");
  if (!response.ok) throw new Error(pathaoErrorMessage(body, response.status));
  const data = (body.data ?? {}) as { data?: PathaoStore[] } | PathaoStore[];
  const stores = Array.isArray(data) ? data : (data.data ?? []);
  return { stores, mode };
}


async function claimCourierSend(orderId: string, label: string) {
  const claimed = await prisma.order.updateMany({ where: { id: orderId, deletedAt: null, OR: [{ courierName: null }, { courierName: "" }] }, data: { courierName: `Sending:${label}` } });
  return claimed.count === 1;
}
async function releaseCourierClaim(orderId: string, label: string) {
  await prisma.order.updateMany({ where: { id: orderId, courierName: `Sending:${label}` }, data: { courierName: null } }).catch(() => {});
}

app.post("/api/admin/orders/:id/send-pathao", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, order.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  if (sd.pathaoConsignmentId) return res.status(400).json({ error: `Order already sent via Pathao (${String(sd.pathaoConsignmentId)})` });
  if (order.courierName && order.courierName.trim().toLowerCase() !== "pathao") return res.status(400).json({ error: `Order already sent via ${order.courierName}` });

  const shipping = (order.shippingDetails ?? {}) as { name?: string; phone?: string; address?: string; district?: string; division?: string };
  const name = (shipping.name ?? "").trim();
  const phoneDigits = (shipping.phone ?? "").replace(/\D/g, "");
  const phone = phoneDigits.startsWith("880") ? `0${phoneDigits.slice(3)}` : phoneDigits;
  const address = [shipping.address, shipping.district, shipping.division].map((v) => (v ?? "").trim()).filter(Boolean).join(", ");
  if (name.length < 3) return res.status(400).json({ error: "Recipient name must be at least 3 characters for Pathao" });
  if (!/^01[3-9]\d{8}$/.test(phone)) return res.status(400).json({ error: "A valid Bangladesh mobile number is required before courier dispatch" });
  if (address.length < 10) return res.status(400).json({ error: "Recipient address must be at least 10 characters for Pathao" });

  try {
    const config = await loadCourierConfig();
    const p = config.pathao;
    if (!p?.enabled) return res.status(400).json({ error: "Pathao is not enabled" });
    if (!p.apiToken) return res.status(400).json({ error: "Save the Pathao API token first" });
    let storeId = p.storeId ? Number(p.storeId) : 0;
    if (!storeId) {
      const { stores } = await fetchPathaoStores();
      const chosen = stores.find((s) => s.is_default_store) ?? stores.find((s) => s.is_active === 1 || s.is_active === true) ?? stores[0];
      storeId = Number(chosen?.store_id ?? 0);
      if (!storeId) return res.status(400).json({ error: "No Pathao store found. Create a store in the Pathao merchant panel first, or set the Store ID in Delivery settings." });
    }
    const items = Array.isArray(order.orderItems) ? (order.orderItems as Array<{ name?: string; qty?: number }>) : [];
    const quantity = Math.max(1, items.reduce((sum, item) => sum + (Number(item.qty) || 0), 0));
    const weight = Math.min(10, Math.max(0.5, Number(p.defaultWeightKg) || 0.5));
    if (!(await claimCourierSend(order.id, "Pathao"))) return res.status(409).json({ error: "Order is already being sent to a courier. Check before retrying." });
    const { response, body, mode } = await pathaoFetch("/v2/orders", {
      method: "POST",
      body: {
        store_id: storeId,
        merchant_order_id: order.id,
        recipient_name: name.slice(0, 64),
        recipient_phone: phone,
        recipient_address: address.slice(0, 220),
        delivery_type: 48,
        item_type: 2,
        special_instruction: "Placed from web store",
        item_quantity: quantity,
        item_weight: weight,
        item_description: items.map((item) => item.name).filter(Boolean).join(", ").slice(0, 200) || "Parcel",
        amount_to_collect: order.paymentStatus === "UNPAID" ? Math.round(Number(order.totalAmount)) : 0,
      },
    });
    const data = (body.data ?? {}) as { consignment_id?: string; order_status?: string; delivery_fee?: number };
    if (!response.ok || !data.consignment_id) { await releaseCourierClaim(order.id, "Pathao"); return res.status(502).json({ error: pathaoErrorMessage(body, response.status) }); }
    const updated = await prisma.order.update({
      where: { id: order.id, deletedAt: null },
      data: {
        status: "IN_COURIER",
        courierName: "Pathao",
        courierTrackingId: String(data.consignment_id),
        shippingDetails: { ...sd, pathaoConsignmentId: String(data.consignment_id), pathaoStatus: data.order_status ?? "Pending", pathaoStatusSlug: "pending", pathaoDeliveryFee: data.delivery_fee, pathaoMode: mode, pathaoSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue,
      },
    });
    await prisma.orderStatusHistory.create({ data: { orderId: order.id, fromStatus: order.status, toStatus: updated.status, paymentStatus: updated.paymentStatus, changedById: req.user?.id } });
    await recordActivity(req, "COURIER_SEND", "Order", order.id, { status: order.status, courierName: order.courierName, courierTrackingId: order.courierTrackingId }, { status: updated.status, courierName: updated.courierName, courierTrackingId: updated.courierTrackingId });
    res.json({ ok: true, consignment: data, order: updated });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error && error.name === "TimeoutError" ? "Pathao timed out. Result unknown - check Pathao panel before retrying. Do not resend yet." : error instanceof Error ? error.message : "Could not reach Pathao API" });
  }
});

app.post("/api/admin/orders/:id/sync-pathao", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  const consignmentId = String(sd.pathaoConsignmentId ?? "");
  if ((order.courierName ?? "").trim().toLowerCase() !== "pathao" || !consignmentId)
    return res.status(400).json({ error: "Order is not sent via Pathao API" });
  try {
    const { response, body } = await pathaoFetch(`/v2/orders/${encodeURIComponent(consignmentId)}/info`);
    const data = (body.data ?? {}) as { order_status?: string; order_status_slug?: string; payment_status?: string };
    if (!response.ok || !data.order_status) return res.status(502).json({ error: pathaoErrorMessage(body, response.status) });
    const updated = await prisma.order.update({
      where: { id: order.id, deletedAt: null },
      data: { shippingDetails: { ...sd, pathaoStatus: data.order_status, pathaoStatusSlug: data.order_status_slug ?? data.order_status.toLowerCase().replaceAll(" ", "_"), pathaoPaymentStatus: data.payment_status, pathaoSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue },
    });
    res.json({ ok: true, order_status: data.order_status, order_status_slug: data.order_status_slug, pathaoSyncedAt: (updated.shippingDetails as Record<string, unknown>)?.pathaoSyncedAt });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error && error.name === "TimeoutError" ? "Pathao timed out. Result unknown - check Pathao panel before retrying. Do not resend yet." : error instanceof Error ? error.message : "Could not reach Pathao API" });
  }
});


// RedX OpenAPI: JWT in API-ACCESS-TOKEN header, sandbox/live hosts.
function redxHost(mode?: string) {
  return mode === "live" ? "https://openapi.redx.com.bd/v1.0.0-beta" : "https://sandbox.redx.com.bd/v1.0.0-beta";
}

function redxErrorMessage(body: unknown, status: number) {
  const b = (body ?? {}) as { message?: string; error?: string; errors?: Record<string, string[] | string> };
  if (b.errors && typeof b.errors === "object") {
    const first = Object.entries(b.errors)[0];
    if (first) return `${first[0]}: ${Array.isArray(first[1]) ? first[1].join(", ") : first[1]}`;
  }
  return b.message || b.error || `RedX error (${status})`;
}

async function redxFetch(path: string, init: { method?: string; body?: unknown } = {}) {
  const config = await loadCourierConfig();
  const r = config.redx;
  if (!r?.enabled) throw new Error("RedX is not enabled");
  if (!r.apiKey) throw new Error("Save the RedX API access token first");
  const response = await fetch(`${redxHost(r.mode)}${path}`, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", Accept: "application/json", "API-ACCESS-TOKEN": `Bearer ${r.apiKey}` },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { response, body, mode: r.mode ?? "sandbox", config: r };
}

type RedxPickupStore = { id?: number | string; name?: string; area_name?: string };
async function fetchRedxPickupStores() {
  const { response, body, mode } = await redxFetch("/pickup/stores");
  if (!response.ok) throw new Error(redxErrorMessage(body, response.status));
  const stores = Array.isArray(body.pickup_stores) ? (body.pickup_stores as RedxPickupStore[]) : [];
  return { stores, mode };
}

app.post("/api/admin/orders/:id/send-redx", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, order.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  if (sd.redxTrackingId) return res.status(400).json({ error: `Order already sent via RedX (${String(sd.redxTrackingId)})` });
  if (order.courierName && order.courierName.trim().toLowerCase() !== "redx") return res.status(400).json({ error: `Order already sent via ${order.courierName}` });

  const shipping = (order.shippingDetails ?? {}) as { name?: string; phone?: string; address?: string; district?: string; division?: string };
  const name = (shipping.name ?? "").trim();
  const phoneDigits = (shipping.phone ?? "").replace(/\D/g, "");
  const phone = phoneDigits.startsWith("880") ? `0${phoneDigits.slice(3)}` : phoneDigits;
  const address = [shipping.address, shipping.district, shipping.division].map((v) => (v ?? "").trim()).filter(Boolean).join(", ");
  if (!name) return res.status(400).json({ error: "Recipient name is missing on this order" });
  if (!/^01[3-9]\d{8}$/.test(phone)) return res.status(400).json({ error: "A valid Bangladesh mobile number is required before courier dispatch" });
  if (address.length < 5) return res.status(400).json({ error: "Recipient address is too short" });

  try {
    const config = await loadCourierConfig();
    const r = config.redx;
    if (!r?.enabled) return res.status(400).json({ error: "RedX is not enabled" });
    if (!r.apiKey) return res.status(400).json({ error: "Save the RedX API access token first" });
    let pickupStoreId = r.pickupStoreId ? Number(r.pickupStoreId) : 0;
    if (!pickupStoreId) {
      const { stores } = await fetchRedxPickupStores().catch(() => ({ stores: [] as RedxPickupStore[], mode: r.mode ?? "sandbox" }));
      pickupStoreId = Number(stores[0]?.id ?? 0);
    }
    const items = Array.isArray(order.orderItems) ? (order.orderItems as Array<{ name?: string; qty?: number; price?: number }>) : [];
    const declaredValue = Math.round(items.reduce((sum, item) => sum + (Number(item.price) || 0) * (Number(item.qty) || 1), 0)) || Math.round(Number(order.totalAmount));
    if (!(await claimCourierSend(order.id, "RedX"))) return res.status(409).json({ error: "Order is already being sent to a courier. Check before retrying." });
    const { response, body, mode } = await redxFetch("/parcel", {
      method: "POST",
      body: {
        customer_name: name,
        customer_phone: phone,
        customer_address: address,
        ...(shipping.district?.trim() ? { delivery_area: shipping.district.trim() } : {}),
        merchant_invoice_id: order.id,
        cash_collection_amount: String(order.paymentStatus === "UNPAID" ? Math.round(Number(order.totalAmount)) : 0),
        parcel_weight: String(Math.max(1, Math.round(Number(r.defaultWeightGrams) || 500))),
        instruction: "Placed from web store",
        value: String(declaredValue),
        is_closed_box: Boolean(r.isClosedBox),
        ...(pickupStoreId ? { pickup_store_id: pickupStoreId } : {}),
        parcel_details_json: items.length
          ? items.map((item) => ({ name: item.name || "Parcel", category: "clothing", value: Math.round((Number(item.price) || 0) * (Number(item.qty) || 1)) }))
          : [{ name: "Parcel", category: "clothing", value: declaredValue }],
      },
    });
    const trackingId = typeof body.tracking_id === "string" ? body.tracking_id : "";
    if (!response.ok || !trackingId) { await releaseCourierClaim(order.id, "RedX"); return res.status(502).json({ error: redxErrorMessage(body, response.status) }); }
    const updated = await prisma.order.update({
      where: { id: order.id, deletedAt: null },
      data: {
        status: "IN_COURIER",
        courierName: "RedX",
        courierTrackingId: trackingId,
        shippingDetails: { ...sd, redxTrackingId: trackingId, redxStatus: "pickup-pending", redxMode: mode, redxSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue,
      },
    });
    await prisma.orderStatusHistory.create({ data: { orderId: order.id, fromStatus: order.status, toStatus: updated.status, paymentStatus: updated.paymentStatus, changedById: req.user?.id } });
    await recordActivity(req, "COURIER_SEND", "Order", order.id, { status: order.status, courierName: order.courierName, courierTrackingId: order.courierTrackingId }, { status: updated.status, courierName: updated.courierName, courierTrackingId: updated.courierTrackingId });
    res.json({ ok: true, tracking_id: trackingId, order: updated });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error && error.name === "TimeoutError" ? "RedX timed out. Result unknown - check RedX panel before retrying. Do not resend yet." : error instanceof Error ? error.message : "Could not reach RedX API" });
  }
});

app.post("/api/admin/orders/:id/sync-redx", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  const trackingId = String(sd.redxTrackingId ?? "");
  if ((order.courierName ?? "").trim().toLowerCase() !== "redx" || !trackingId)
    return res.status(400).json({ error: "Order is not sent via RedX API" });
  try {
    const { response, body } = await redxFetch(`/parcel/info/${encodeURIComponent(trackingId)}`);
    const parcel = (body.parcel ?? {}) as { status?: string; charge?: number };
    if (!response.ok || !parcel.status) return res.status(502).json({ error: redxErrorMessage(body, response.status) });
    const updated = await prisma.order.update({
      where: { id: order.id, deletedAt: null },
      data: { shippingDetails: { ...sd, redxStatus: parcel.status, redxCharge: parcel.charge, redxSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue },
    });
    res.json({ ok: true, order_status: parcel.status, redxSyncedAt: (updated.shippingDetails as Record<string, unknown>)?.redxSyncedAt });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error && error.name === "TimeoutError" ? "RedX timed out. Result unknown - check RedX panel before retrying. Do not resend yet." : error instanceof Error ? error.message : "Could not reach RedX API" });
  }
});


// CarryBee Developers API v2: Client-ID / Client-Secret / Client-Context headers.
function carrybeeHost(mode?: string) {
  return mode === "live" ? "https://developers.carrybee.com" : "https://sandbox.carrybee.com";
}

function carrybeeErrorMessage(body: unknown, status: number) {
  const b = (body ?? {}) as { message?: string; error?: string | boolean; errors?: Record<string, string[] | string> };
  if (b.errors && typeof b.errors === "object") {
    const first = Object.entries(b.errors)[0];
    if (first) return `${first[0]}: ${Array.isArray(first[1]) ? first[1].join(", ") : first[1]}`;
  }
  if (typeof b.message === "string" && b.message) return b.message;
  return typeof b.error === "string" && b.error ? b.error : `CarryBee error (${status})`;
}

async function carrybeeFetch(path: string, init: { method?: string; body?: unknown } = {}) {
  const config = await loadCourierConfig();
  const c = config.carrybee;
  if (!c?.enabled) throw new Error("CarryBee is not enabled");
  if (!c.clientId || !c.clientSecret || !c.clientContext) throw new Error("Save the CarryBee Client ID, Client Secret and Client Context first");
  const response = await fetch(`${carrybeeHost(c.mode)}${path}`, {
    method: init.method ?? "GET",
    headers: { "Content-Type": "application/json", Accept: "application/json", "Client-ID": c.clientId, "Client-Secret": c.clientSecret, "Client-Context": c.clientContext },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { response, body, mode: c.mode ?? "sandbox", config: c };
}

type CarrybeeStore = { id?: string | number; name?: string; is_active?: boolean; is_default_pickup_store?: boolean };
async function fetchCarrybeeStores() {
  const { response, body, mode } = await carrybeeFetch("/api/v2/stores");
  if (!response.ok || body.error === true) throw new Error(carrybeeErrorMessage(body, response.status));
  const data = (body.data ?? {}) as { stores?: CarrybeeStore[] };
  return { stores: Array.isArray(data.stores) ? data.stores : [], mode };
}


// Customer block list (fake orders): operational table, no Prisma schema change.
// Blocked phone/IP cannot place orders anywhere on the site (checkout API).
let customerBlocksReady: Promise<void> | null = null;
function ensureCustomerBlocksTable() {
  customerBlocksReady ??= prisma.$executeRawUnsafe(
    "CREATE TABLE IF NOT EXISTS customer_blocks (id VARCHAR(64) NOT NULL PRIMARY KEY, phone VARCHAR(32) NULL, ip VARCHAR(64) NULL, reason VARCHAR(255) NULL, order_id VARCHAR(64) NULL, customer_name VARCHAR(191) NULL, created_by VARCHAR(64) NULL, created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE KEY uq_customer_blocks_phone (phone), UNIQUE KEY uq_customer_blocks_ip (ip))"
  ).then(() => undefined);
  return customerBlocksReady;
}

function normalizeBdPhone(value: unknown): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  const local = digits.startsWith("880") ? `0${digits.slice(3)}` : digits;
  return /^01[3-9]\d{8}$/.test(local) ? local : "";
}

async function findCustomerBlock(phone: string, ip: string) {
  if (!phone && !ip) return null;
  await ensureCustomerBlocksTable();
  const rows = await prisma.$queryRaw<Array<{ id: string; phone: string | null; ip: string | null }>>`
    SELECT id, phone, ip FROM customer_blocks
    WHERE (${phone} <> '' AND phone = ${phone}) OR (${ip} <> '' AND ip = ${ip})
    LIMIT 1`;
  return rows[0] ?? null;
}

app.post("/api/admin/orders/:id/block-customer", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const parsed = z.object({ blockPhone: z.boolean().default(true), blockIp: z.boolean().default(true), reason: z.string().trim().max(255).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: "Invalid block request" });
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id) } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, order.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  const shipping = (order.shippingDetails ?? {}) as { name?: string; phone?: string };
  const phone = parsed.data.blockPhone ? normalizeBdPhone(order.customerPhone || shipping.phone) : "";
  const ip = parsed.data.blockIp ? (order.ipAddress || "").trim() : "";
  if (!phone && !ip) return res.status(400).json({ error: "This order has no valid phone or IP to block" });
  await ensureCustomerBlocksTable();
  // One row per identifier so phone and IP can be unblocked independently.
  if (phone) {
    await prisma.$executeRaw`
      INSERT INTO customer_blocks (id, phone, ip, reason, order_id, customer_name, created_by)
      VALUES (${randomUUID()}, ${phone}, NULL, ${parsed.data.reason || null}, ${order.id}, ${order.customerName || shipping.name || null}, ${req.user?.id ?? null})
      ON DUPLICATE KEY UPDATE reason = VALUES(reason), order_id = VALUES(order_id), customer_name = VALUES(customer_name), created_by = VALUES(created_by)`;
  }
  if (ip) {
    await prisma.$executeRaw`
      INSERT INTO customer_blocks (id, phone, ip, reason, order_id, customer_name, created_by)
      VALUES (${randomUUID()}, NULL, ${ip}, ${parsed.data.reason || null}, ${order.id}, ${order.customerName || shipping.name || null}, ${req.user?.id ?? null})
      ON DUPLICATE KEY UPDATE reason = VALUES(reason), order_id = VALUES(order_id), customer_name = VALUES(customer_name), created_by = VALUES(created_by)`;
  }
  await recordActivity(req, "BLOCK_CUSTOMER", "Order", order.id, undefined, { phone: phone || undefined, ip: ip || undefined, reason: parsed.data.reason });
  res.json({ ok: true, blockedPhone: phone || null, blockedIp: ip || null });
});

app.get("/api/admin/customer-blocks", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (_req, res) => {
  await ensureCustomerBlocksTable();
  const blocks = await prisma.$queryRaw<Array<{ id: string; phone: string | null; ip: string | null; reason: string | null; order_id: string | null; customer_name: string | null; created_at: Date }>>`
    SELECT id, phone, ip, reason, order_id, customer_name, created_at FROM customer_blocks ORDER BY created_at DESC LIMIT 500`;
  res.json({ blocks });
});

app.delete("/api/admin/customer-blocks/:id", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  await ensureCustomerBlocksTable();
  const deleted = await prisma.$executeRaw`DELETE FROM customer_blocks WHERE id = ${String(req.params.id)}`;
  if (!deleted) return res.status(404).json({ error: "Block not found" });
  await recordActivity(req, "UNBLOCK_CUSTOMER", "CustomerBlock", String(req.params.id));
  res.json({ ok: true });
});

app.post("/api/admin/orders/:id/send-carrybee", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, order.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  if (sd.carrybeeConsignmentId) return res.status(400).json({ error: `Order already sent via CarryBee (${String(sd.carrybeeConsignmentId)})` });
  if (order.courierName && order.courierName.trim().toLowerCase() !== "carrybee") return res.status(400).json({ error: `Order already sent via ${order.courierName}` });

  const shipping = (order.shippingDetails ?? {}) as { name?: string; phone?: string; address?: string; district?: string; division?: string };
  const name = (shipping.name ?? "").trim();
  const phoneDigits = (shipping.phone ?? "").replace(/\D/g, "");
  const phone = phoneDigits.startsWith("880") ? `0${phoneDigits.slice(3)}` : phoneDigits;
  const address = [shipping.address, shipping.district, shipping.division].map((v) => (v ?? "").trim()).filter(Boolean).join(", ");
  if (name.length < 2) return res.status(400).json({ error: "Recipient name is missing on this order" });
  if (!/^01[3-9]\d{8}$/.test(phone)) return res.status(400).json({ error: "A valid Bangladesh mobile number is required before courier dispatch" });
  if (address.length < 10) return res.status(400).json({ error: "Recipient address must be at least 10 characters" });

  try {
    const config = await loadCourierConfig();
    const c = config.carrybee;
    if (!c?.enabled) return res.status(400).json({ error: "CarryBee is not enabled" });
    let storeId = (c.storeId ?? "").trim();
    if (!storeId) {
      const { stores } = await fetchCarrybeeStores();
      const chosen = stores.find((s) => s.is_default_pickup_store) ?? stores.find((s) => s.is_active !== false) ?? stores[0];
      storeId = chosen?.id != null ? String(chosen.id) : "";
    }
    if (!storeId) return res.status(400).json({ error: "No CarryBee pickup store found. Create a store in the CarryBee merchant panel first." });
    const items = Array.isArray(order.orderItems) ? (order.orderItems as Array<{ name?: string; qty?: number }>) : [];
    const quantity = Math.min(200, Math.max(1, items.reduce((sum, item) => sum + (Number(item.qty) || 1), 0)));
    if (!(await claimCourierSend(order.id, "CarryBee"))) return res.status(409).json({ error: "Order is already being sent to a courier. Check before retrying." });
    const { response, body, mode } = await carrybeeFetch("/api/v2/orders", {
      method: "POST",
      body: {
        store_id: storeId,
        merchant_order_id: order.id.slice(0, 50),
        delivery_type: 1,
        product_type: 1,
        recipient_phone: phone,
        recipient_name: name.slice(0, 99),
        recipient_address: address.slice(0, 200),
        special_instruction: "Placed from web store",
        product_description: items.map((item) => item.name).filter(Boolean).join(", ").slice(0, 255) || "Parcel",
        item_weight: Math.min(25000, Math.max(1, Math.round(Number(c.defaultWeightGrams) || 500))),
        item_quantity: quantity,
        collectable_amount: order.paymentStatus === "UNPAID" ? Math.min(100000, Math.round(Number(order.totalAmount))) : 0,
        is_closed_box: Boolean(c.isClosedBox),
      },
    });
    const data = (body.data ?? {}) as { order?: { consignment_id?: string; delivery_fee?: number; cod_fee?: number } };
    const consignmentId = typeof data.order?.consignment_id === "string" ? data.order.consignment_id : "";
    if (!response.ok || body.error === true || !consignmentId) { await releaseCourierClaim(order.id, "CarryBee"); return res.status(502).json({ error: carrybeeErrorMessage(body, response.status) }); }
    const updated = await prisma.order.update({
      where: { id: order.id, deletedAt: null },
      data: {
        status: "IN_COURIER",
        courierName: "CarryBee",
        courierTrackingId: consignmentId,
        shippingDetails: { ...sd, carrybeeConsignmentId: consignmentId, carrybeeStatus: "created", carrybeeDeliveryFee: data.order?.delivery_fee, carrybeeCodFee: data.order?.cod_fee, carrybeeMode: mode, carrybeeSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue,
      },
    });
    await prisma.orderStatusHistory.create({ data: { orderId: order.id, fromStatus: order.status, toStatus: updated.status, paymentStatus: updated.paymentStatus, changedById: req.user?.id } });
    await recordActivity(req, "COURIER_SEND", "Order", order.id, { status: order.status, courierName: order.courierName, courierTrackingId: order.courierTrackingId }, { status: updated.status, courierName: updated.courierName, courierTrackingId: updated.courierTrackingId });
    res.json({ ok: true, consignment_id: consignmentId, order: updated });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error && error.name === "TimeoutError" ? "CarryBee connection timed out" : error instanceof Error ? error.message : "Could not reach CarryBee API" });
  }
});

app.post("/api/admin/orders/:id/sync-carrybee", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  const consignmentId = String(sd.carrybeeConsignmentId ?? "");
  if ((order.courierName ?? "").trim().toLowerCase() !== "carrybee" || !consignmentId)
    return res.status(400).json({ error: "Order is not sent via CarryBee API" });
  try {
    const { response, body } = await carrybeeFetch(`/api/v2/orders/${encodeURIComponent(consignmentId)}/details`);
    const data = (body.data ?? {}) as { transfer_status?: string; payment_status?: string };
    if (!response.ok || body.error === true || !data.transfer_status) return res.status(502).json({ error: carrybeeErrorMessage(body, response.status) });
    const updated = await prisma.order.update({
      where: { id: order.id, deletedAt: null },
      data: { shippingDetails: { ...sd, carrybeeStatus: data.transfer_status, carrybeePaymentStatus: data.payment_status, carrybeeSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue },
    });
    res.json({ ok: true, order_status: data.transfer_status, carrybeeSyncedAt: (updated.shippingDetails as Record<string, unknown>)?.carrybeeSyncedAt });
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error && error.name === "TimeoutError" ? "CarryBee connection timed out" : error instanceof Error ? error.message : "Could not reach CarryBee API" });
  }
});

app.post("/api/admin/orders/:id/send-steadfast", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if (req.user && !staffCanAccessOrderItems(req.user, order.orderItems)) return res.status(403).json({ error: "Not authorized for this order" });
  const courierDetails = (order.shippingDetails as Record<string, unknown> | null) ?? {};
  const phoneDigits = String(courierDetails.phone ?? "").replace(/\D/g, "");
  const localPhone = phoneDigits.startsWith("880") ? `0${phoneDigits.slice(3)}` : phoneDigits;
  if (!/^01[3-9]\d{8}$/.test(localPhone)) return res.status(400).json({ error: "A valid Bangladesh mobile number is required before courier dispatch" });
  if (![courierDetails.address, courierDetails.district, courierDetails.division].some((value) => typeof value === "string" && value.trim())) return res.status(400).json({ error: "A delivery address is required before courier dispatch" });
  if (order.courierName && order.courierName !== "Steadfast") return res.status(400).json({ error: `Order already sent via ${order.courierName}` });

  const settings = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { courierConfig: true } });
  if (!settings || !settings.courierConfig) return res.status(400).json({ error: "Steadfast is not configured" });
  const courier = (settings.courierConfig as { encrypted?: string })?.encrypted
    ? (decrypt<{ steadfast?: { enabled?: boolean; apiKey?: string; secretKey?: string; webhookSecret?: string } }>(String((settings.courierConfig as { encrypted?: string }).encrypted)) ?? {})
    : {};
  const sf = courier.steadfast;
  if (!sf?.enabled) return res.status(400).json({ error: "Steadfast is not enabled" });
  if (!sf.apiKey || !sf.secretKey) return res.status(400).json({ error: "Steadfast API credentials missing" });

  const shipping = (order.shippingDetails ?? {}) as { name?: string; phone?: string; address?: string };
  const name = (shipping.name ?? "").trim();
  const phoneDigitsNormalized = (shipping.phone ?? "").replace(/[^0-9]/g, "");
  const phone = phoneDigitsNormalized.startsWith("880") ? `0${phoneDigitsNormalized.slice(3)}` : phoneDigitsNormalized;
  const address = (shipping.address ?? "").trim();
  if (!name) return res.status(400).json({ error: "Recipient name is missing on this order" });
  if (!/^01[0-9]{9}$/.test(phone)) return res.status(400).json({ error: `Invalid recipient phone: ${phone || "missing"}` });
  if (address.length < 5) return res.status(400).json({ error: "Recipient address is too short" });

  const codAmount = order.paymentStatus === "UNPAID" ? Number(order.totalAmount) : 0;

  let response: Response;
  try {
    if (!(await claimCourierSend(order.id, "Steadfast"))) return res.status(409).json({ error: "Order is already being sent to a courier. Check before retrying." });
    response = await fetch("https://portal.packzy.com/api/v1/create_order", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Api-Key": sf.apiKey,
        "Secret-Key": sf.secretKey,
      },
      body: JSON.stringify({
        invoice: order.id,
        recipient_name: name,
        recipient_phone: phone,
        recipient_address: address.slice(0, 250),
        cod_amount: codAmount,
        note: "Placed from web store",
      }),
    });
  } catch {
    return res.status(502).json({ error: "Steadfast result unknown. Check Steadfast panel before retrying. Do not resend yet." });
  }
  const body = (await response.json().catch(() => ({}))) as {
    status?: number;
    message?: string;
    consignment?: { consignment_id?: number; tracking_code?: string; invoice?: string };
  };
  if (!response.ok || body.status !== 200 || !body.consignment) {
    await releaseCourierClaim(order.id, "Steadfast");
    return res.status(502).json({ error: body.message || `Steadfast error (${response.status})` });
  }

  const tracking = String(body.consignment.tracking_code ?? body.consignment.consignment_id ?? "");
  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  const updated = await prisma.order.update({
    where: { id: order.id, deletedAt: null },
    data: {
      status: "IN_COURIER",
      courierName: "Steadfast",
      courierTrackingId: tracking,
      shippingDetails: { ...sd, sfConsignmentId: body.consignment.consignment_id != null ? String(body.consignment.consignment_id) : undefined, sfTrackingCode: tracking || undefined } as Prisma.InputJsonValue,
    },
  });
  await prisma.orderStatusHistory.create({ data: { orderId: order.id, fromStatus: order.status, toStatus: updated.status, paymentStatus: updated.paymentStatus, changedById: req.user?.id } });
  await recordActivity(req, "COURIER_SEND", "Order", order.id, { status: order.status, courierName: order.courierName, courierTrackingId: order.courierTrackingId }, { status: updated.status, courierName: updated.courierName, courierTrackingId: updated.courierTrackingId });
  res.json({ ok: true, consignment: body.consignment, order: updated });
});

function getSteadfastClient() {
  return prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { courierConfig: true } });
}
function decodeSteadfast(settings: { courierConfig: unknown } | null) {
  if (!settings?.courierConfig) return null;
  const courier = (settings.courierConfig as { encrypted?: string })?.encrypted
    ? (decrypt<{ steadfast?: { enabled?: boolean; apiKey?: string; secretKey?: string; webhookSecret?: string } }>(String((settings.courierConfig as { encrypted?: string }).encrypted)) ?? {})
    : {};
  const sf = courier.steadfast;
  if (!sf?.enabled || !sf.apiKey || !sf.secretKey) return null;
  return sf as { apiKey: string; secretKey: string };
}

app.post("/api/admin/orders/:id/sync-steadfast", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const order = await prisma.order.findFirst({ where: { id: String(req.params.id), deletedAt: null } });
  if (!order) return res.status(404).json({ error: "Order not found" });
  if ((order.courierName ?? "").trim().toLowerCase() !== "steadfast" || !order.courierTrackingId)
    return res.status(400).json({ error: "Order is not sent via Steadfast" });

  const sf = await getSteadfastClient().then(decodeSteadfast);
  if (!sf) return res.status(400).json({ error: "Steadfast API credentials missing" });

  let response: Response;
  try {
    response = await fetch(`https://portal.packzy.com/api/v1/status_by_trackingcode/${encodeURIComponent(order.courierTrackingId)}`, {
      headers: { "Content-Type": "application/json", "Api-Key": sf.apiKey, "Secret-Key": sf.secretKey },
    });
  } catch {
    return res.status(502).json({ error: "Steadfast result unknown. Check Steadfast panel before retrying. Do not resend yet." });
  }
  const body = (await response.json().catch(() => ({}))) as { status?: number; delivery_status?: string; message?: string };
  if (!response.ok || body.status !== 200 || !body.delivery_status) {
    return res.status(502).json({ error: body.message || `Steadfast error (${response.status})` });
  }

  const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
  const updated = await prisma.order.update({
    where: { id: order.id, deletedAt: null },
    data: { shippingDetails: { ...sd, sfStatus: body.delivery_status, sfTrackingCode: sd.sfTrackingCode ?? order.courierTrackingId, sfSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue },
  });
  res.json({ ok: true, delivery_status: body.delivery_status, sfSyncedAt: (updated.shippingDetails as Record<string, unknown>)?.sfSyncedAt });
});

app.post("/api/admin/orders/sync-all-steadfast", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (req, res) => {
  const sf = await getSteadfastClient().then(decodeSteadfast);
  if (!sf) return res.status(400).json({ error: "Steadfast API credentials missing" });
  const cursor = typeof req.query.cursor === "string" ? req.query.cursor : undefined;
  const where: Prisma.OrderWhereInput = { deletedAt: null, courierName: "steadfast", courierTrackingId: { not: null }, ...(cursor ? { id: { gt: cursor } } : {}), ...visibleOrderWhere(req.user) };
  const candidates = await prisma.order.findMany({ where, orderBy: { id: "asc" }, take: 26, select: { id: true, courierTrackingId: true, shippingDetails: true, orderItems: true } });
  const hasMore = candidates.length > 25;
  const parcels = candidates.slice(0, 25);
  if (!parcels.length) return res.json({ ok: true, synced: 0, failed: 0, statuses: {}, hasMore: false });
  const statuses: Record<string, string> = {};
  let failed = 0;
  for (const order of parcels) {
    try {
      const response = await fetch(`https://portal.packzy.com/api/v1/status_by_trackingcode/${encodeURIComponent(order.courierTrackingId!)}`, {
        headers: { "Content-Type": "application/json", "Api-Key": sf.apiKey, "Secret-Key": sf.secretKey },
      });
      const body = (await response.json().catch(() => ({}))) as { status?: number; delivery_status?: string };
      if (response.ok && body.status === 200 && body.delivery_status) {
        const sd = (order.shippingDetails ?? {}) as Record<string, unknown>;
        await prisma.order.update({
          where: { id: order.id, deletedAt: null },
          data: { shippingDetails: { ...sd, sfStatus: body.delivery_status, sfTrackingCode: sd.sfTrackingCode ?? order.courierTrackingId, sfSyncedAt: new Date().toISOString() } as Prisma.InputJsonValue },
        });
        statuses[order.id] = body.delivery_status;
      } else failed++;
    } catch {
      failed++;
    }
  }
  res.json({ ok: true, synced: parcels.length - failed, failed, statuses, hasMore, nextCursor: hasMore ? parcels[parcels.length - 1].id : undefined });
});

app.get("/api/admin/steadfast/balance", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("orders"), async (_req, res) => {
  const sf = await getSteadfastClient().then(decodeSteadfast);
  if (!sf) return res.status(400).json({ error: "Steadfast API credentials missing" });

  let response: Response;
  try {
    response = await fetch("https://portal.packzy.com/api/v1/get_balance", {
      headers: { "Content-Type": "application/json", "Api-Key": sf.apiKey, "Secret-Key": sf.secretKey },
    });
  } catch {
    return res.status(502).json({ error: "Steadfast result unknown. Check Steadfast panel before retrying. Do not resend yet." });
  }
  const body = (await response.json().catch(() => ({}))) as { status?: number; current_balance?: number; message?: string };
  if (!response.ok || body.status !== 200 || typeof body.current_balance !== "number") {
    return res.status(502).json({ error: body.message || `Steadfast error (${response.status})` });
  }
  res.json({ ok: true, balance: body.current_balance, fetchedAt: new Date().toISOString() });
});

app.post("/api/admin/test-courier", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const parsed = z.object({ provider: z.enum(["steadfast", "pathao", "redx", "carrybee"]) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Choose a supported courier" });
  const row = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { courierConfig: true } });
  const encrypted = row?.courierConfig as { encrypted?: string } | null;
  const config = encrypted?.encrypted ? decrypt<CourierConfigShape>(encrypted.encrypted) : {};
  const provider = parsed.data.provider;
  try {
    if (provider === "steadfast") {
      const sf = config?.steadfast;
      if (!sf?.apiKey || !sf?.secretKey) return res.status(400).json({ error: "Save the Steadfast API key and secret first" });
      const response = await fetch("https://portal.packzy.com/api/v1/get_balance", { headers: { "Content-Type": "application/json", "Api-Key": sf.apiKey, "Secret-Key": sf.secretKey }, signal: AbortSignal.timeout(10000) });
      const body = await response.json().catch(() => ({})) as { status?: number; current_balance?: number; message?: string };
      if (!response.ok || body.status !== 200) return res.status(502).json({ error: body.message || `Steadfast connection failed (${response.status})` });
      return res.json({ ok: true, message: `Connected. Balance: ৳${body.current_balance ?? "available"}` });
    }
    if (provider === "pathao") {
      const p = config?.pathao;
      if (!p?.apiToken) return res.status(400).json({ error: "Save the Pathao API token first (Pathao panel > Developer's API > API V2.0)" });
      const { stores, mode } = await fetchPathaoStores();
      if (!stores.length) return res.json({ ok: true, message: `Connected to Pathao ${mode}, but no store found. Create a store in the Pathao merchant panel before sending orders.`, stores });
      const chosen = stores.find((s) => s.is_default_store) ?? stores[0];
      return res.json({ ok: true, message: `Connected to Pathao ${mode}. Store: ${chosen.store_name ?? "Store"} (ID ${chosen.store_id})${stores.length > 1 ? `, ${stores.length} stores total` : ""}. No shipment was created.`, stores });
    }
    if (provider === "redx") {
      if (!config?.redx?.apiKey) return res.status(400).json({ error: "Save the RedX API access token first (RedX panel > Developer APIs)" });
      const { stores, mode } = await fetchRedxPickupStores();
      if (!stores.length) return res.json({ ok: true, message: `Connected to RedX ${mode}, but no pickup store found. Create a pickup store in the RedX merchant panel before sending orders.`, stores });
      return res.json({ ok: true, message: `Connected to RedX ${mode}. Pickup store: ${stores[0].name ?? "Store"} (ID ${stores[0].id})${stores.length > 1 ? `, ${stores.length} pickup stores total` : ""}. No parcel was created.`, stores });
    }
    if (provider === "carrybee") {
    if (!config?.carrybee?.clientId || !config?.carrybee?.clientSecret || !config?.carrybee?.clientContext) return res.status(400).json({ error: "Save the CarryBee Client ID, Client Secret and Client Context first (CarryBee panel > Developer > API Credentials)" });
    const { stores, mode } = await fetchCarrybeeStores();
    if (!stores.length) return res.json({ ok: true, message: `Connected to CarryBee ${mode}, but no pickup store found. Create a store in the CarryBee merchant panel before sending orders.`, stores });
    const chosen = stores.find((s) => s.is_default_pickup_store) ?? stores[0];
      return res.json({ ok: true, message: `Connected to CarryBee ${mode}. Store: ${chosen.name ?? "Store"} (ID ${chosen.id})${stores.length > 1 ? `, ${stores.length} stores total` : ""}. No shipment was created.`, stores });
    }
  } catch (error) {
    return res.status(502).json({ error: error instanceof Error && error.name === "TimeoutError" ? "Courier connection timed out" : error instanceof Error && error.message ? error.message : "Could not reach courier API" });
  }
});

app.post("/api/admin/categories", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const data = z
    .object({
      name: z.string().trim().min(2),
      slug: z.string().min(1),
      parentId: z.string().optional(),
      image: z.string().max(500).nullable().optional(),
      attributeSchema: z.unknown().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid category" });
  res.status(201).json(await prisma.category.create({ data: { ...data.data, attributeSchema: data.data.attributeSchema as Prisma.InputJsonValue } }));
});

app.patch("/api/admin/categories/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const data = z
    .object({
      name: z.string().trim().min(2).optional(),
      slug: z.string().min(1).optional(),
      parentId: z.string().nullable().optional(),
      image: z.string().max(500).nullable().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid category update" });
  res.json(await prisma.category.update({ where: { id: String(req.params.id) }, data: data.data }));
});

app.delete("/api/admin/categories/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const id = String(req.params.id);
  const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
  const moveTo = typeof body.moveToCategoryId === "string" && body.moveToCategoryId.trim() ? body.moveToCategoryId.trim() : null;
  if (moveTo && moveTo === id) return res.status(400).json({ error: "Cannot move products to the same category" });
  const category = await prisma.category.findUnique({ where: { id } });
  if (!category) return res.status(404).json({ error: "Category not found" });
  const descendants = [id];
  for (let index = 0; index < descendants.length; index++) {
    const children = await prisma.category.findMany({ where: { parentId: descendants[index] }, select: { id: true } });
    descendants.push(...children.map((child) => child.id));
  }
  const linkedProducts = await prisma.productCategory.findMany({ where: { categoryId: { in: descendants } }, select: { productId: true } });
  const productIds = [...new Set(linkedProducts.map((link) => link.productId))];
  const products = productIds.length;
  if (products > 0 && !moveTo) return res.status(400).json({ error: "Choose a destination category for products before deleting" });
  if (moveTo) {
    if (descendants.includes(moveTo)) return res.status(400).json({ error: "Destination cannot be this category or one of its sub-categories" });
    const target = await prisma.category.findUnique({ where: { id: moveTo }, select: { id: true } });
    if (!target) return res.status(400).json({ error: "Destination category not found" });
  }
  await prisma.$transaction(async (tx) => {
    if (moveTo) {
      await tx.product.updateMany({ where: { categoryId: { in: descendants } }, data: { categoryId: moveTo } });
      await tx.productCategory.deleteMany({ where: { categoryId: { in: descendants } } });
      if (productIds.length) await tx.productCategory.createMany({ data: productIds.map((productId) => ({ productId, categoryId: moveTo })), skipDuplicates: true });
    }
    await tx.category.delete({ where: { id } });
  });
  await recordActivity(req, "DELETE", "Category", id, category, { movedProducts: productIds.length, moveToCategoryId: moveTo });
  res.status(204).end();
});

app.post("/api/admin/products", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const data = z
    .object({
      categoryId: z.string().optional(),
      categoryIds: z.array(z.string().min(1)).min(1).optional(),
      name: z.string().min(2),
      slug: z.string().min(1).optional(),
      description: z.string().min(10),
      longDescription: z.string().optional(),
      seoTitle: z.string().max(200).nullable().optional(),
      seoDescription: z.string().max(500).nullable().optional(),
      isActive: z.boolean().optional(),
      price: z.number().nonnegative(),
      salePrice: z.number().nonnegative().optional(),
      weight: z.number().nonnegative().nullable().optional(),
      stock: z.number().int().nonnegative().optional(),
      manageStock: z.boolean().optional(),
      sku: z.string().trim().max(100).optional(),
      productType: z.enum(["SIMPLE", "VARIABLE"]).optional(),
      images: z.array(z.string().url().or(z.string().regex(/^\//))).min(1),
      imageDetails: z.array(z.object({ url: z.string(), altText: z.string().nullable().optional(), title: z.string().nullable().optional(), sortOrder: z.number().int().nonnegative().optional(), isFeatured: z.boolean().optional() })).optional(),
      attributes: z.array(attributeSchema).optional(),
      variations: z.array(variationSchema).optional(),
      productAttributes: z.unknown().optional(),
      variants: z.unknown().optional(),
      variationImages: z.unknown().optional(),
      isPerishable: z.boolean().optional(),
      showOnHome: z.boolean().optional(),
      expiryDate: z.string().datetime().optional(),
    })
    .safeParse(req.body);
  if (!data.success) {
    return res.status(400).json({ error: "Invalid product", details: data.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  }
  const { expiryDate, variationImages, imageDetails, attributes, variations, categoryId, categoryIds, ...product } = data.data;
  const selectedCategoryIds = [...new Set(categoryIds?.length ? categoryIds : categoryId ? [categoryId] : [])];
  if (!selectedCategoryIds.length) return res.status(400).json({ error: "Select at least one category" });
  const productSlug = await uniqueProductSlug(product.slug || product.name);
  try {
    const imagesArr = product.images as string[];
    const sorted = imageDetails && imageDetails.length
      ? [...imageDetails].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      : imagesArr.map((url, index) => ({ url, altText: null as string | null, title: null as string | null, sortOrder: index, isFeatured: index === 0 }));
    const hasFeatured = sorted.some((i) => i.isFeatured);
    const normalizedDetails = sorted.length
      ? sorted.map((i, index) => ({ url: i.url, altText: i.altText, title: i.title, sortOrder: index, isFeatured: !hasFeatured ? index === 0 : Boolean(i.isFeatured) }))
      : imagesArr.map((url, index) => ({ url, altText: null as string | null, title: null as string | null, sortOrder: index, isFeatured: index === 0 }));
    const created = await prisma.product.create({
      data: {
        ...product,
        slug: productSlug,
        category: { connect: { id: selectedCategoryIds[0] } },
        categoryLinks: { create: selectedCategoryIds.map((id) => ({ category: { connect: { id } } })) },
        images: normalizedDetails.filter((i) => i.isFeatured).concat(normalizedDetails.filter((i) => !i.isFeatured)).map((i) => i.url) as unknown as Prisma.InputJsonValue,
        productAttributes: (product as { productAttributes?: unknown }).productAttributes as Prisma.InputJsonValue,
        variants: (product as { variants?: unknown }).variants as Prisma.InputJsonValue,
        variationImages: variationImages as Prisma.InputJsonValue,
        imagesDetails: { create: normalizedDetails },
        expiryDate: expiryDate ? new Date(expiryDate) : undefined,
      },
    });
    if (attributes && variations) {
      await replaceProductVariations(created.id, attributes, variations, product.sku || undefined);
    }
    const result = await prisma.product.findUnique({
      where: { id: created.id },
      include: { category: { select: { name: true } }, imagesDetails: { orderBy: { sortOrder: "asc" } }, attributes: { include: { values: true } }, variations: { include: { attributes: true } } },
    });
    await recordActivity(req, "CREATE", "Product", created.id, undefined, result);
    res.status(201).json(result);
  } catch (error) {
    if (error instanceof PrismaClientKnownRequestError && error.code === "P2002") {
      return res.status(409).json({ error: "A product with this slug already exists - change the product name or slug" });
    }
    throw error;
  }
});

app.post("/api/admin/upload", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), upload.single("image"), async (req, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: "No image file provided" });
  try {
    const url = await uploadImage(file, req.body.kind === "hero");
    await prisma.mediaAsset.upsert({ where: { url }, create: { url }, update: {} });
    res.status(201).json({ url });
  } catch (error) {
    console.error("Upload failed:", error);
    res.status(502).json({ error: error instanceof Error ? error.message : "Failed to upload image" });
  }
});

// Media library: files and metadata managed independently from product forms.
app.get("/api/admin/media", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const files = await listImages();
  await prisma.mediaAsset.createMany({ data: files.map((file) => ({ url: file.url })), skipDuplicates: true });
  const [assets, productImages] = await Promise.all([
    prisma.mediaAsset.findMany({ where: { url: { in: files.map((file) => file.url) } } }),
    prisma.productImage.findMany({ where: { url: { in: files.map((file) => file.url) } }, select: { url: true, altText: true, title: true } }),
  ]);
  const metadata = new Map(assets.map((asset) => [asset.url, asset]));
  for (const image of productImages) {
    const asset = metadata.get(image.url);
    if (!asset) continue;
    asset.altText ??= image.altText;
    asset.title ??= image.title;
  }
  const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 40));
  const items = files.slice((page - 1) * limit, page * limit).map((file) => ({ ...file, ...(metadata.get(file.url) ?? {}) }));
  res.json({ items, page, limit, total: files.length, hasMore: page * limit < files.length });
});

app.post("/api/admin/media", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), upload.single("image"), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "No image file provided" });
  const url = await uploadImage(req.file);
  const asset = await prisma.mediaAsset.upsert({ where: { url }, create: { url }, update: {} });
  res.status(201).json(asset);
});

app.patch("/api/admin/media/:id", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const parsed = z.object({ altText: z.string().max(500).nullable().optional(), title: z.string().max(500).nullable().optional(), description: z.string().max(10000).nullable().optional() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid media details" });
  const asset = await prisma.mediaAsset.findUnique({ where: { id: String(req.params.id) } });
  if (!asset) return res.status(404).json({ error: "Image not found" });
  const updated = await prisma.mediaAsset.update({ where: { id: asset.id }, data: parsed.data });
  await prisma.productImage.updateMany({ where: { url: asset.url }, data: { altText: parsed.data.altText, title: parsed.data.title } });
  res.json(updated);
});

function removeMediaUrl(value: unknown, url: string): unknown {
  if (value === url) return undefined;
  if (Array.isArray(value)) return value.filter((item) => item !== url).map((item) => removeMediaUrl(item, url));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).flatMap(([key, item]) => item === url ? [] : [[key, removeMediaUrl(item, url)]]));
  return value;
}

app.delete("/api/admin/media/:id", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: String(req.params.id) } });
  if (!asset) return res.status(404).json({ error: "Image not found" });
  await deleteImage(asset.url);
  const [products, variations, attributes, configs] = await Promise.all([
    prisma.product.findMany({ select: { id: true, images: true, productAttributes: true, variants: true, variationImages: true } }),
    prisma.productVariation.findMany({ select: { id: true, image: true, gallery: true } }),
    prisma.attributeValue.findMany({ select: { id: true, image: true } }),
    prisma.storeConfig.findMany({ select: { id: true, logoUrl: true, marketingPixels: true, chatConfig: true, themeSettings: true, homePageConfig: true, heroBannerConfig: true, navigationConfig: true } }),
  ]);
  await prisma.$transaction(async (tx) => {
    await tx.productImage.deleteMany({ where: { url: asset.url } });
    for (const product of products) {
      const images = (Array.isArray(product.images) ? product.images : []).filter((image) => image !== asset.url);
      const productAttributes = removeMediaUrl(product.productAttributes, asset.url) as Prisma.InputJsonValue | undefined;
      const variants = removeMediaUrl(product.variants, asset.url) as Prisma.InputJsonValue | undefined;
      const variationImages = removeMediaUrl(product.variationImages, asset.url) as Prisma.InputJsonValue | undefined;
      const changed = images.length !== (Array.isArray(product.images) ? product.images.length : 0)
        || JSON.stringify(productAttributes) !== JSON.stringify(product.productAttributes)
        || JSON.stringify(variants) !== JSON.stringify(product.variants)
        || JSON.stringify(variationImages) !== JSON.stringify(product.variationImages);
      if (changed) await tx.product.update({ where: { id: product.id }, data: {
        ...(images.length !== (Array.isArray(product.images) ? product.images.length : 0) ? { images: images as Prisma.InputJsonValue } : {}),
        ...(productAttributes !== undefined ? { productAttributes } : {}),
        ...(variants !== undefined ? { variants } : {}),
        ...(variationImages !== undefined ? { variationImages } : {}),
      } });
    }
    await tx.category.updateMany({ where: { image: asset.url }, data: { image: null } });
    for (const variation of variations) {
      const gallery = removeMediaUrl(variation.gallery, asset.url) as Prisma.InputJsonValue | undefined;
      if (variation.image === asset.url || JSON.stringify(gallery) !== JSON.stringify(variation.gallery)) {
        await tx.productVariation.update({ where: { id: variation.id }, data: { ...(variation.image === asset.url ? { image: null } : {}), ...(gallery !== undefined ? { gallery } : {}) } });
      }
    }
    await tx.attributeValue.updateMany({ where: { image: asset.url }, data: { image: null } });
    for (const config of configs) {
      const update = {
        ...(config.logoUrl === asset.url ? { logoUrl: null } : {}),
        ...(config.marketingPixels ? { marketingPixels: removeMediaUrl(config.marketingPixels, asset.url) as Prisma.InputJsonValue } : {}),
        ...(config.chatConfig ? { chatConfig: removeMediaUrl(config.chatConfig, asset.url) as Prisma.InputJsonValue } : {}),
        ...(config.themeSettings ? { themeSettings: removeMediaUrl(config.themeSettings, asset.url) as Prisma.InputJsonValue } : {}),
        ...(config.homePageConfig ? { homePageConfig: removeMediaUrl(config.homePageConfig, asset.url) as Prisma.InputJsonValue } : {}),
        ...(config.heroBannerConfig ? { heroBannerConfig: removeMediaUrl(config.heroBannerConfig, asset.url) as Prisma.InputJsonValue } : {}),
        ...(config.navigationConfig ? { navigationConfig: removeMediaUrl(config.navigationConfig, asset.url) as Prisma.InputJsonValue } : {}),
      };
      if (Object.keys(update).length) await tx.storeConfig.update({ where: { id: config.id }, data: update });
    }
    await tx.mediaAsset.delete({ where: { id: asset.id } });
  });
  await recordActivity(req, "DELETE", "Media", asset.id, asset, { url: asset.url, deleted: true });
  res.status(204).end();
});

// Product image management (gallery CRUD)
// GET  /api/admin/products/:id/images
// POST /api/admin/products/:id/images        { urls: string[] }  (attach existing uploaded images)
// PATCH /api/admin/products/images/:imgId    { altText?, title?, isFeatured?, sortOrder? }
// POST /api/admin/products/images/:imgId/toggle-featured
// DELETE /api/admin/products/:id/images/:imgId

async function syncProductImages(productId: string) {
  const rows = await prisma.productImage.findMany({ where: { productId }, orderBy: { sortOrder: "asc" } });
  const featuredFirst = rows.filter((r) => r.isFeatured).concat(rows.filter((r) => !r.isFeatured));
  await prisma.product.update({
    where: { id: productId },
    data: { images: featuredFirst.map((r) => r.url) as unknown as Prisma.InputJsonValue },
  });
  return rows;
}

app.get("/api/admin/products/:id/images", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const images = await prisma.productImage.findMany({
    where: { productId: String(req.params.id) },
    orderBy: { sortOrder: "asc" },
  });
  res.json(images);
});

app.post("/api/admin/products/:id/images", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const data = z.object({ urls: z.array(z.string().url().or(z.string().regex(/^\//))).min(1) }).safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid image payload" });
  const productId = String(req.params.id);
  const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true } });
  if (!product) return res.status(404).json({ error: "Product not found" });
  const nextOrder = await prisma.productImage.count({ where: { productId } });
  await prisma.productImage.createMany({
    data: data.data.urls.map((url, index) => ({
      productId,
      url,
      sortOrder: nextOrder + index,
      isFeatured: nextOrder + index === 0,
    })),
  });
  const rows = await syncProductImages(productId);
  res.status(201).json(rows);
});

app.patch("/api/admin/products/images/:imgId", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const data = z
    .object({
      altText: z.string().nullable().optional(),
      title: z.string().nullable().optional(),
      isFeatured: z.boolean().optional(),
      sortOrder: z.number().int().nonnegative().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid image update" });
  const img = await prisma.productImage.update({ where: { id: String(req.params.imgId) }, data: data.data });
  if (data.data.isFeatured === true) {
    await prisma.productImage.updateMany({ where: { productId: img.productId, id: { not: img.id } }, data: { isFeatured: false } });
  }
  await syncProductImages(img.productId);
  res.json(await prisma.productImage.findMany({ where: { productId: img.productId }, orderBy: { sortOrder: "asc" } }));
});

app.post("/api/admin/products/images/:imgId/toggle-featured", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const img = await prisma.productImage.findUnique({ where: { id: String(req.params.imgId) } });
  if (!img) return res.status(404).json({ error: "Image not found" });
  await prisma.productImage.updateMany({ where: { productId: img.productId }, data: { isFeatured: false } });
  await prisma.productImage.update({ where: { id: img.id }, data: { isFeatured: true } });
  await syncProductImages(img.productId);
  res.json(await prisma.productImage.findMany({ where: { productId: img.productId }, orderBy: { sortOrder: "asc" } }));
});

app.delete("/api/admin/products/:id/images/:imgId", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const img = await prisma.productImage.findUnique({ where: { id: String(req.params.imgId) } });
  if (!img || img.productId !== String(req.params.id)) return res.status(404).json({ error: "Image not found" });
  await prisma.productImage.delete({ where: { id: img.id } });
  const remaining = await syncProductImages(img.productId);
  if (remaining.length > 0) {
    const hasFeatured = remaining.some((r) => r.isFeatured);
    if (!hasFeatured) {
      await prisma.productImage.update({ where: { id: remaining[0].id }, data: { isFeatured: true } });
      await syncProductImages(img.productId);
    }
  }
  res.status(204).end();
});

// Product Variations Management
const variationInclude = { attributes: { include: { attribute: { select: { id: true, name: true } }, value: true } } } as const;

app.post("/api/admin/products/:id/generate-variations", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const id = String(req.params.id);
  const data = z
    .object({
      attributes: z.array(z.object({ id: z.string().min(1), name: z.string().min(1), values: z.array(z.object({ id: z.string().min(1), value: z.string().min(1) })).min(1) })).min(1),
      basePrice: z.number().nonnegative().optional(),
      baseStock: z.number().int().nonnegative().optional(),
      skuPrefix: z.string().trim().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid generate request", details: data.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  const product = await prisma.product.findUnique({ where: { id } });
  if (!product) return res.status(404).json({ error: "Product not found" });

  const attrDetails = await prisma.productAttribute.findMany({ where: { productId: id }, include: { values: true } });
  const attrTempMap = new Map<string, string>();
  data.data.attributes.forEach((a) => {
    const real = attrDetails.find((ad) => ad.name.toLowerCase() === a.name.trim().toLowerCase());
    attrTempMap.set(a.id, real?.id ?? "");
    a.values.forEach((v) => {
      const realVal = real?.values.find((rv) => rv.value.toLowerCase() === v.value.trim().toLowerCase());
      if (realVal) v.id = realVal.id;
    });
  });

  const { created } = await generateVariationsForProduct(
    id,
    data.data.attributes.map((a) => ({ id: attrTempMap.get(a.id) || a.id, name: a.name, values: a.values })),
    { basePrice: data.data.basePrice ?? Number(product.price), baseStock: data.data.baseStock ?? 0, skuPrefix: data.data.skuPrefix || product.sku || undefined }
  );

  res.status(201).json({ created, variations: await prisma.productVariation.findMany({ where: { productId: id }, include: variationInclude, orderBy: { createdAt: "asc" } }) });
});

app.patch("/api/admin/products/variations/:vid", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const vid = String(req.params.vid);
  const data = z
    .object({
      name: z.string().trim().min(1).optional(),
      sku: z.string().trim().max(100).nullable().optional(),
      price: z.number().nonnegative().optional(),
      salePrice: z.number().nonnegative().nullable().optional(),
      stock: z.number().int().nonnegative().optional(),
      manageStock: z.boolean().optional(),
      weight: z.number().nonnegative().nullable().optional(),
      image: z.string().nullable().optional(),
      gallery: z.array(z.string()).optional(),
      description: z.string().nullable().optional(),
      status: z.enum(["active", "disabled"]).optional(),
      isDefault: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid variation update" });

  let skuFinal: string | null | undefined;
  if (data.data.sku !== undefined) {
    const trim = data.data.sku?.trim();
    if (trim) {
      const existing = await prisma.productVariation.findFirst({ where: { sku: trim.toUpperCase(), id: { not: vid } }, select: { id: true } });
      if (existing) return res.status(409).json({ error: "SKU already in use by another variation" });
      skuFinal = trim.toUpperCase();
    } else {
      skuFinal = null;
    }
  }

  const { isDefault, ...rest } = data.data;
  const variation = await prisma.productVariation.update({ where: { id: vid }, data: { ...rest, ...(skuFinal !== undefined ? { sku: skuFinal } : {}), gallery: rest.gallery ? (rest.gallery as Prisma.InputJsonValue) : undefined } });

  if (isDefault === true) {
    await prisma.product.update({ where: { id: variation.productId }, data: { defaultVariationId: variation.id } });
  } else if (isDefault === false && variation.productId) {
    const prod = await prisma.product.findUnique({ where: { id: variation.productId }, select: { defaultVariationId: true } });
    if (prod?.defaultVariationId === variation.id) {
      await prisma.product.update({ where: { id: variation.productId }, data: { defaultVariationId: null } });
    }
  }

  res.json(await prisma.productVariation.findUnique({ where: { id: vid }, include: variationInclude }));
});

app.post("/api/admin/products/variations/:vid/duplicate", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const vid = String(req.params.vid);
  const source = await prisma.productVariation.findUnique({ where: { id: vid }, include: { attributes: true } });
  if (!source) return res.status(404).json({ error: "Variation not found" });
  const sku = await makeUniqueSku(source.sku ? `${source.sku}-COPY` : "VAR");
  const created = await prisma.productVariation.create({
    data: {
      productId: source.productId,
      name: `${source.name} (Copy)`,
      sku,
      price: source.price,
      salePrice: source.salePrice,
      stock: source.stock,
      manageStock: source.manageStock,
      weight: source.weight,
      image: source.image,
      gallery: source.gallery as Prisma.InputJsonValue | undefined,
      description: source.description,
      status: source.status,
      attributes: { create: source.attributes.map((a) => ({ attributeId: a.attributeId, valueId: a.valueId })) },
    },
  });
  res.status(201).json(created);
});

app.delete("/api/admin/products/variations/:vid", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const variation = await prisma.productVariation.findUnique({ where: { id: String(req.params.vid) }, select: { id: true, productId: true } });
  if (!variation) return res.status(404).json({ error: "Variation not found" });
  await prisma.productVariation.delete({ where: { id: variation.id } });
  const prod = await prisma.product.findUnique({ where: { id: variation.productId }, select: { defaultVariationId: true } });
  if (prod?.defaultVariationId === variation.id) {
    const first = await prisma.productVariation.findFirst({ where: { productId: variation.productId }, orderBy: { createdAt: "asc" } });
    await prisma.product.update({ where: { id: variation.productId }, data: { defaultVariationId: first?.id ?? null } });
  }
  res.status(204).end();
});

app.post("/api/admin/products/:id/variations/bulk", requireAuth, requireRole("ADMIN", "STAFF"), requireStaffArea("products"), async (req, res) => {
  const productId = String(req.params.id);
  const data = z
    .object({
      ids: z.array(z.string()).min(1),
      action: z.enum(["setPrice", "setSalePrice", "setStock", "setStatus", "enable", "disable", "delete"]),
      value: z.number().nonnegative().optional().or(z.enum(["active", "disabled"])).or(z.unknown()),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid bulk action" });

  const { ids, action, value } = data.data;

  if (action === "delete") {
    await prisma.productVariation.deleteMany({ where: { id: { in: ids }, productId } });
  } else if (action === "setPrice") {
    await prisma.productVariation.updateMany({ where: { id: { in: ids }, productId }, data: { price: value as number } });
  } else if (action === "setSalePrice") {
    await prisma.productVariation.updateMany({ where: { id: { in: ids }, productId }, data: { salePrice: value === 0 ? null : (value as number) } });
  } else if (action === "setStock") {
    await prisma.productVariation.updateMany({ where: { id: { in: ids }, productId }, data: { stock: value as number } });
  } else if (action === "setStatus") {
    await prisma.productVariation.updateMany({ where: { id: { in: ids }, productId }, data: { status: value === "disabled" ? "disabled" : "active" } });
  } else if (action === "enable") {
    await prisma.productVariation.updateMany({ where: { id: { in: ids }, productId }, data: { status: "active" } });
  } else if (action === "disable") {
    await prisma.productVariation.updateMany({ where: { id: { in: ids }, productId }, data: { status: "disabled" } });
  }

  res.json(await prisma.productVariation.findMany({ where: { productId }, include: variationInclude, orderBy: { createdAt: "asc" } }));
});

// Admin Coupons Management APIs
app.get("/api/admin/coupons", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  res.json(await prisma.coupon.findMany({ orderBy: { createdAt: "desc" } }));
});

app.post("/api/admin/coupons", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const data = z
    .object({
      code: z.string().trim().toUpperCase().min(3),
      type: z.enum(["PERCENTAGE", "FLAT"]),
      value: z.number().positive(),
      minSpend: z.number().nonnegative().optional(),
      maxDiscount: z.number().nonnegative().optional(),
      usageLimit: z.number().int().positive().optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid coupon data" });

  const coupon = await prisma.coupon.create({ data: data.data });
  res.status(201).json(coupon);
});

app.delete("/api/admin/coupons/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const id = String(req.params.id);
  const prior = await prisma.coupon.findUnique({ where: { id } });
  await prisma.coupon.delete({ where: { id } });
  await recordActivity(req, "DELETE", "Coupon", id, prior, { deleted: true });
  res.status(204).end();
});

// Admin Reviews Moderation APIs
app.get("/api/admin/reviews", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1); const limit = Math.min(100, Math.max(10, Number(req.query.limit) || 30));
  const [items, total] = await Promise.all([prisma.review.findMany({ include: { product: { select: { name: true } }, user: { select: { name: true, email: true } } }, orderBy: { createdAt: "desc" }, skip: (page - 1) * limit, take: limit }), prisma.review.count()]);
  res.json({ items, total, page, limit, hasMore: page * limit < total });
});

app.patch("/api/admin/reviews/:id", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const data = z.object({ isApproved: z.boolean() }).safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid review update" });
  res.json(await prisma.review.update({ where: { id: String(req.params.id) }, data: data.data }));
});

app.delete("/api/admin/reviews/:id", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  await prisma.review.delete({ where: { id: String(req.params.id) } });
  res.status(204).end();
});

// Admin Staff Management APIs
app.get("/api/admin/staff", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  res.json(await prisma.user.findMany({ where: { role: "STAFF" }, select: { id: true, name: true, email: true, role: true, staffType: true, allowedCategories: true, createdAt: true } }));
});

app.post("/api/admin/staff", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const data = z
    .object({
      name: z.string().trim().min(2),
      email: z.string().email(),
      password: z.string().min(12).max(128).regex(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z\d]).+$/, "Use at least 12 characters with upper/lowercase letters, a number and a symbol"),
      staffType: z.enum(["ORDER_MANAGER", "PRODUCT_MANAGER"]),
      allowedCategories: z.array(z.string()).optional(),
    })
    .safeParse(req.body);
  if (!data.success) return res.status(400).json({ error: "Invalid staff payload" });

  const existing = await prisma.user.findUnique({ where: { email: data.data.email } });
  if (existing) return res.status(409).json({ error: "Email already registered" });

  const passwordHash = await bcrypt.hash(data.data.password, 12);
  const staff = await prisma.user.create({
    data: {
      name: data.data.name,
      email: data.data.email,
      passwordHash,
      role: "STAFF",
      staffType: data.data.staffType,
      allowedCategories: data.data.allowedCategories ? (data.data.allowedCategories as Prisma.InputJsonValue) : undefined,
    },
  });

  await recordActivity(req, "CREATE", "Staff", staff.id, undefined, { id: staff.id, name: staff.name, email: staff.email, role: staff.role, staffType: staff.staffType });

  res.status(201).json({ id: staff.id, name: staff.name, email: staff.email, role: staff.role });
});

app.delete("/api/admin/staff/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const id = String(req.params.id);
  const prior = await prisma.user.findUnique({ where: { id }, select: { id: true, name: true, email: true, role: true, staffType: true } });
  await prisma.user.delete({ where: { id } });
  await recordActivity(req, "DELETE", "Staff", id, prior, { deleted: true });
  res.status(204).end();
});

// Keys whose decrypted values are secrets and must never reach the browser.
const SECRET_MASK = "••••••••";
const SECRET_KEYS = new Set([
  "appKey",
  "appSecret",
  "password",
  "storePassword",
  "pass",
  "apiKey",
  "secretKey",
  "clientSecret",
  "secretAccessKey",
  "privateKey",
  "refreshToken",
  "apiToken",
  "clientContext",
  "webhookSecret",
]);

/** Recursively replace secret string values with a mask for browser responses. */
function maskSecrets<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => maskSecrets(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry && typeof entry === "object") out[key] = maskSecrets(entry);
    else if (typeof entry === "string" && entry !== "" && SECRET_KEYS.has(key)) out[key] = SECRET_MASK;
    else out[key] = entry;
  }
  return out as T;
}

/** Deep-merge new config over prior, treating masked/empty values as "keep prior". */
function mergeSecretConfig<T extends Record<string, unknown>>(oldValue: T | undefined, newValue: T | undefined): T | undefined {
  if (!newValue) return oldValue;
  if (!oldValue) return newValue;
  const out: Record<string, unknown> = { ...oldValue };
  for (const [key, value] of Object.entries(newValue)) {
    if (value === undefined || value === SECRET_MASK) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) out[key] = mergeSecretConfig(oldValue[key] as Record<string, unknown>, value as Record<string, unknown>);
    else out[key] = value;
  }
  return out as T;
}

app.patch("/api/admin/config", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  if (req.user?.role !== "ADMIN") {
    const keys = Object.keys((req.body ?? {}) as Record<string, unknown>);
    if (keys.some((k) => k !== "shippingConfig")) return res.status(403).json({ error: "Only Admin can change these settings" });
  }
  const data = z
    .object({
      storeName: z.string().min(2).max(100).optional(),
      logoUrl: z.string().url().optional(),
      themeSettings: z.unknown().optional(),
      featureFlags: z.object({ reviews: z.boolean().optional(), wishlist: z.boolean().optional(), coupons: z.boolean().optional(), cod: z.boolean().optional(), addToCart: z.boolean().optional(), checkoutEmail: z.boolean().optional(), bottomNav: z.boolean().optional(), productCallButton: z.boolean().optional(), productWhatsappButton: z.boolean().optional(), treatFacebookTrafficAsPaid: z.boolean().optional(), attributeSelection: z.enum(["card", "checkout"]).optional() }).optional(),
      checkoutForm: z.object({
        name: z.object({ enabled: z.boolean().optional(), required: z.boolean().optional(), label: z.string().max(80).optional(), placeholder: z.string().max(120).optional(), width: z.enum(["half", "full"]).optional() }).optional(),
        phone: z.object({ enabled: z.boolean().optional(), required: z.boolean().optional(), label: z.string().max(80).optional(), placeholder: z.string().max(120).optional(), width: z.enum(["half", "full"]).optional() }).optional(),
        email: z.object({ enabled: z.boolean().optional(), required: z.boolean().optional(), label: z.string().max(80).optional(), placeholder: z.string().max(120).optional(), width: z.enum(["half", "full"]).optional() }).optional(),
        address: z.object({ enabled: z.boolean().optional(), required: z.boolean().optional(), label: z.string().max(80).optional(), placeholder: z.string().max(120).optional(), width: z.enum(["half", "full"]).optional() }).optional(),
        district: z.object({ enabled: z.boolean().optional(), required: z.boolean().optional(), label: z.string().max(80).optional(), placeholder: z.string().max(120).optional(), width: z.enum(["half", "full"]).optional() }).optional(),
        division: z.object({ enabled: z.boolean().optional(), required: z.boolean().optional(), label: z.string().max(80).optional(), placeholder: z.string().max(120).optional(), width: z.enum(["half", "full"]).optional() }).optional(),
      }).optional(),
      shippingConfig: z
        .object({
          defaultCharge: z.number().min(0).max(100000).optional(),
          freeAbove: z.number().min(0).max(1000000).nullable().optional(),
          zones: z
            .array(
              z.object({
                name: z.string().max(80).optional(),
                charge: z.number().min(0).max(100000).optional(),
                districts: z.array(z.string().max(80)).max(200).optional(),
              }),
            )
            .max(50)
            .optional(),
          options: z.array(z.object({ id: z.string().max(80).optional(), name: z.string().min(1).max(80), charge: z.number().min(0).max(100000) })).max(20).optional(),
        })
        .optional(),
      marketingPixels: z.unknown().optional(),
      chatConfig: z.object({
        enabled: z.boolean().optional(),
        whatsapp: z.object({ enabled: z.boolean().optional(), number: z.string().trim().refine((v) => !v || /^(?:01[3-9]\d{8}|8801[3-9]\d{8})$/.test(v.replace(/[\s()+-]/g, "")), "Enter a valid Bangladesh mobile number").optional(), template: z.string().max(500).optional() }).optional(),
        messenger: z.object({ enabled: z.boolean().optional(), url: z.string().url().refine((v) => !v || v.startsWith("https://"), "Messenger URL must use HTTPS").optional() }).optional(),
        phone: z.string().trim().refine((v) => !v || /^(?:01[3-9]\d{8}|8801[3-9]\d{8})$/.test(v.replace(/[\s()+-]/g, "")), "Enter a valid Bangladesh mobile number").optional(),
      }).optional(),
      homePageConfig: z
        .object({
          layout: z.enum(["classic", "catalog"]).optional(),
          sectionVisibility: z
            .object({
              hero: z.boolean().optional(),
              categories: z.boolean().optional(),
              products: z.boolean().optional(),
              collections: z.boolean().optional(),
              trust: z.boolean().optional(),
              promos: z.boolean().optional(),
              announcement: z.boolean().optional(),
            })
            .optional(),
          categories: z
            .object({
              maxCategories: z.number().int().min(1).max(50).optional(),
              selectionMode: z.enum(["automatic", "manual"]).optional(),
              categoryIds: z.array(z.string()).max(100).optional(),
              mode: z.enum(["grid", "carousel", "loop"]).optional(),
              auto: z.boolean().optional(),
              loop: z.boolean().optional(),
              seconds: z.number().int().min(1).max(60).optional(),
              pagination: z.boolean().optional(),
              perView: z.object({ mobile: z.number().min(0.5).max(10), tablet: z.number().min(0.5).max(12), desktop: z.number().min(0.5).max(16) }).optional(),
              eyebrow: z.string().max(60).optional(),
              title: z.string().max(120).optional(),
              accent: z.string().max(120).optional(),
              countLabel: z.string().max(40).optional(),
            })
            .optional(),
          popularProducts: z
            .object({
              eyebrow: z.string().max(80).optional(),
              title: z.string().max(120).optional(),
              limit: z.number().int().min(1).max(50).optional(),
              mode: z.enum(["slider", "grid"]).optional(),
              auto: z.boolean().optional(),
            })
            .optional(),
          sections: z
            .array(
              z.object({
                id: z.string().min(1),
                title: z.string().optional(),
                categoryIds: z.array(z.string()).min(1),
                mode: z.enum(["carousel", "grid", "responsive", "infinite"]),
                productLimit: z.number().int().min(1).max(50).optional(),
                auto: z.boolean(),
                seconds: z.number().int().min(1).max(60),
                perView: z.object({ mobile: z.number().min(0.5).max(10), tablet: z.number().min(0.5).max(12), desktop: z.number().min(0.5).max(16) }),
                pagination: z.boolean(),
                loop: z.boolean(),
                showViewAll: z.boolean(),
              })
            )
            .optional(),
          homepageCategories: z.object({
            mode: z.enum(["manual", "automatic"]),
            defaultProductLimit: z.number().int().min(1).max(50).nullable(),
            defaultDisplayStyle: z.enum(["grid", "slider", "loop"]),
            defaultAuto: z.boolean().optional(),
            defaultLoop: z.boolean().optional(),
            defaultSeconds: z.number().int().min(1).max(60).optional(),
            defaultPagination: z.boolean().optional(),
            defaultPerView: z.object({ mobile: z.number().int().min(1).max(12), tablet: z.number().int().min(1).max(12), desktop: z.number().int().min(1).max(12) }).optional(),
            defaultOrder: z.enum(["alphabetical", "newest"]),
            categories: z.array(z.object({
              categoryId: z.string().min(1),
              visible: z.boolean(),
              productLimit: z.number().int().min(1).max(50).nullable().optional(),
              displayStyle: z.enum(["grid", "slider", "loop"]).optional(),
              auto: z.boolean().optional(),
              loop: z.boolean().optional(),
              seconds: z.number().int().min(1).max(60).optional(),
              pagination: z.boolean().optional(),
              perView: z.object({ mobile: z.number().int().min(1).max(12), tablet: z.number().int().min(1).max(12), desktop: z.number().int().min(1).max(12) }).optional(),
            })).max(300),
          }).optional(),
          promoBanners: z
            .array(
              z.object({
                enabled: z.boolean().optional(),
                badge: z.string().max(100).optional(),
                title: z.string().max(150).optional(),
                accent: z.string().max(150).optional(),
                subtitle: z.string().max(300).optional(),
                buttonLabel: z.string().max(80).optional(),
                buttonLink: z.string().max(300).optional(),
                image: z.string().max(500).optional(),
              })
            )
            .max(2)
            .optional(),
          trustBadges: z
            .array(
              z.object({
                enabled: z.boolean().optional(),
                icon: z.string().max(40).optional(),
                title: z.string().max(100).optional(),
                subtitle: z.string().max(200).optional(),
              })
            )
            .max(4)
            .optional(),
          testimonials: z
            .object({
              enabled: z.boolean().optional(),
              eyebrow: z.string().max(60).optional(),
              title: z.string().max(120).optional(),
              accent: z.string().max(120).optional(),
              subtitle: z.string().max(300).optional(),
              items: z
                .array(
                  z.object({
                    init: z.string().max(5).optional(),
                    image: z.string().max(500).nullable().optional(),
                    name: z.string().max(100).optional(),
                    role: z.string().max(150).optional(),
                    quote: z.string().max(500).optional(),
                    rating: z.number().int().min(1).max(5).optional(),
                  })
                )
                .max(12)
                .optional(),
            })
            .optional(),
          footer: z
            .object({
              enabled: z.boolean().optional(),
              brand: z.string().max(100).optional(),
              logo: z.string().max(500).optional(),
              slogan: z.string().max(300).optional(),
              social: z
                .object({
                  facebook: z.string().max(500).optional(),
                  youtube: z.string().max(500).optional(),
                  instagram: z.string().max(500).optional(),
                  whatsapp: z.string().max(500).optional(),
                  phone: z.string().max(60).optional(),
                })
                .optional(),
              showCategories: z.boolean().optional(),
              categoryTitle: z.string().max(80).optional(),
              categoryLimit: z.number().int().min(1).max(20).optional(),
              categories: z
                .array(
                  z.object({
                    label: z.string().max(80).optional(),
                    url: z.string().max(300).optional(),
                  })
                )
                .max(20)
                .optional(),
              contactTitle: z.string().max(80).optional(),
              contact: z
                .object({
                  address: z.string().max(300).optional(),
                  phone: z.string().max(60).optional(),
                  email: z.string().max(200).optional(),
                })
                .optional(),
              copyright: z.string().max(200).optional(),
              credit: z.string().max(120).optional(),
              links: z
                .array(
                  z.object({
                    label: z.string().max(60).optional(),
                    url: z.string().max(200).optional(),
                  })
                )
                .max(10)
                .optional(),
            })
            .optional(),
        })
        .optional(),
      heroBannerConfig: z
        .object({
          enabled: z.boolean().optional(),
          announceEnabled: z.boolean().optional(),
          announceText: z.string().nullable().optional(),
          announceBadge: z.string().max(60).nullable().optional(),
          announceLinkLabel: z.string().max(40).nullable().optional(),
          announceLink: z.string().max(200).nullable().optional(),
          seconds: z.number().int().min(2).max(30).optional(),
          slides: z
            .array(
              z.object({
                id: z.string().min(1),
                image: z.string().nullable().optional(),
                badge: z.string().nullable().optional(),
                title: z.string().nullable().optional(),
                accent: z.string().nullable().optional(),
                subtitle: z.string().nullable().optional(),
                buttonLabel: z.string().nullable().optional(),
                buttonLink: z.string().nullable().optional(),
                secondaryLabel: z.string().nullable().optional(),
                secondaryLink: z.string().nullable().optional(),
              })
            )
            .optional(),
          image: z.string().nullable().optional(),
          badge: z.string().nullable().optional(),
          title: z.string().nullable().optional(),
          accent: z.string().nullable().optional(),
          subtitle: z.string().nullable().optional(),
          buttonLabel: z.string().nullable().optional(),
          buttonLink: z.string().nullable().optional(),
          secondaryLabel: z.string().nullable().optional(),
          secondaryLink: z.string().nullable().optional(),
          trendingPill: z
            .object({
              enabled: z.boolean().optional(),
              topText: z.string().nullable().optional(),
              bottomText: z.string().nullable().optional(),
            })
            .optional(),
        })
        .optional(),
      navigationConfig: z
        .object({
          menus: z
            .array(
              z.object({
                id: z.string().min(1),
                label: z.string().min(1),
                location: z.string().min(1),
                items: z.array(z.any()),
              })
            )
            .default([]),
        })
        .optional(),
      enableIpLimit: z.boolean().optional(),
      cooldownMinutes: z.number().int().min(1).max(1440).optional(),
      paymentConfig: paymentSettingsSchema.optional(),
      emailConfig: z.object({ host: z.string().trim().min(1), port: z.number().int().min(1).max(65535), user: z.string(), pass: z.string(), fromEmail: z.string().email() }).optional(),
      courierConfig: z
        .object({
          steadfast: z.object({ enabled: z.boolean(), apiKey: z.string().optional(), secretKey: z.string().optional(), webhookSecret: z.string().trim().max(500).optional() }).optional(),
          pathao: z.object({ enabled: z.boolean(), mode: z.enum(["sandbox", "live"]).optional(), apiToken: z.string().trim().max(500).optional(), refreshToken: z.string().trim().max(500).optional(), storeId: z.number().int().positive().optional(), defaultWeightKg: z.number().min(0.5).max(10).optional(), clientId: z.string().optional(), clientSecret: z.string().optional(), clientEmail: z.string().email().optional(), password: z.string().optional(), webhookSecret: z.string().trim().max(500).optional() }).optional(),
          redx: z.object({ enabled: z.boolean(), mode: z.enum(["sandbox", "live"]).optional(), apiKey: z.string().trim().max(2000).optional(), pickupStoreId: z.number().int().positive().optional(), defaultWeightGrams: z.number().int().min(1).max(100000).optional(), isClosedBox: z.boolean().optional(), webhookSecret: z.string().trim().max(500).optional() }).optional(),
          carrybee: z.object({ enabled: z.boolean(), mode: z.enum(["sandbox", "live"]).optional(), clientId: z.string().trim().max(200).optional(), clientSecret: z.string().trim().max(500).optional(), clientContext: z.string().trim().max(500).optional(), storeId: z.string().trim().max(100).optional(), defaultWeightGrams: z.number().int().min(1).max(25000).optional(), isClosedBox: z.boolean().optional(), webhookSecret: z.string().trim().max(500).optional() }).optional(),
        })
        .optional(),
      storageConfig: z
        .discriminatedUnion("provider", [
          z.object({
            provider: z.literal("hostinger-object-storage"),
            endpoint: z.string().url().optional(),
            region: z.string().optional(),
            bucket: z.string().min(1).optional(),
            accessKeyId: z.string().min(1).optional(),
            secretAccessKey: z.string().min(1).optional(),
            publicBaseUrl: z.string().url().optional(),
            prefix: z.string().min(1).max(512).regex(/^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[A-Za-z0-9._/-]+$/).optional(),
            pathStyle: z.boolean().optional(),
          }),
          z.object({
            provider: z.literal("local"),
            folderPath: z.string().refine(isPersistentLocalStoragePath, "Use an absolute writable folder outside hbuilds and public_html."),
            publicBaseUrl: z.string().url().refine((value) => {
              try {
                const url = new URL(value);
                return url.pathname.replace(/\/+$/, "") === "/uploads/products" && (process.env.NODE_ENV !== "production" || url.protocol === "https:");
              }
              catch { return false; }
            }, "Use the public URL ending in /uploads/products."),
          }),
        ])
        .optional(),
      aiConfig: z.object({ provider: z.enum(["openai", "gemini"]), apiKey: z.string(), systemPromptOverride: z.string().optional() }).optional(),
    })
    .safeParse(req.body);

  if (!data.success) return res.status(400).json({ error: "Invalid store configuration" });
  const input = data.data;
  const existing = await prisma.storeConfig.findUnique({
    where: { id: "store-config-singleton" },
    select: { featureFlags: true, paymentConfig: true, emailConfig: true, courierConfig: true, storageConfig: true, aiConfig: true, heroBannerConfig: true, homePageConfig: true, themeSettings: true, marketingPixels: true, chatConfig: true, checkoutForm: true, shippingConfig: true, enableIpLimit: true, cooldownMinutes: true },
  });
  const priorPayment = decrypt<PaymentSettings>((existing?.paymentConfig as { encrypted?: string } | null)?.encrypted) ?? {};
  const mergeGateway = <T extends Record<string, unknown>>(oldValue: T | undefined, newValue: T | undefined) =>
    newValue
      ? { ...oldValue, ...Object.fromEntries(Object.entries(newValue).filter(([, value]) => value !== undefined && value !== "" && value !== SECRET_MASK)) }
      : oldValue;

  const paymentConfig = input.paymentConfig
    ? {
        bkash: mergeGateway(priorPayment.bkash, input.paymentConfig.bkash),
        nagad: mergeGateway(priorPayment.nagad, input.paymentConfig.nagad),
        sslcommerz: mergeGateway(priorPayment.sslcommerz, input.paymentConfig.sslcommerz),
      }
    : undefined;

  const priorEmail = decrypt<Record<string, unknown>>((existing?.emailConfig as { encrypted?: string } | null)?.encrypted) ?? {};
  const priorCourier = decrypt<Record<string, unknown>>((existing?.courierConfig as { encrypted?: string } | null)?.encrypted) ?? {};
  const priorStorage = decrypt<Record<string, unknown>>((existing?.storageConfig as { encrypted?: string } | null)?.encrypted) ?? {};
  const priorAi = decrypt<Record<string, unknown>>((existing?.aiConfig as { encrypted?: string } | null)?.encrypted) ?? {};

  const emailConfig = input.emailConfig ? mergeSecretConfig(priorEmail, input.emailConfig as Record<string, unknown>) : undefined;
  const courierConfig = input.courierConfig ? mergeSecretConfig(priorCourier, input.courierConfig as Record<string, unknown>) : undefined;
  const storageConfig = input.storageConfig ? mergeSecretConfig(priorStorage, input.storageConfig as Record<string, unknown>) : undefined;
  const aiConfig = input.aiConfig ? mergeSecretConfig(priorAi, input.aiConfig as Record<string, unknown>) : undefined;

  const config = await prisma.storeConfig.update({
    where: { id: "store-config-singleton" },
    data: {
      ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)),
      themeSettings: input.themeSettings as Prisma.InputJsonValue,
      featureFlags: input.featureFlags ? ({ ...defaultFeatureFlags, ...((existing?.featureFlags as object | null) ?? {}), ...input.featureFlags } as Prisma.InputJsonValue) : undefined,
      marketingPixels: input.marketingPixels as Prisma.InputJsonValue,
      chatConfig: input.chatConfig as Prisma.InputJsonValue,
      homePageConfig: input.homePageConfig
        ? ({
            ...((existing?.homePageConfig as Record<string, unknown>) ?? {}),
            ...input.homePageConfig,
          } as Prisma.InputJsonValue)
        : undefined,
      heroBannerConfig: input.heroBannerConfig
        ? ({ ...((existing?.heroBannerConfig as Record<string, unknown>) ?? {}), ...Object.fromEntries(Object.entries(input.heroBannerConfig).filter(([, v]) => v !== undefined)) } as Prisma.InputJsonValue)
        : undefined,
      navigationConfig: input.navigationConfig as Prisma.InputJsonValue,
      shippingConfig: input.shippingConfig as Prisma.InputJsonValue,
      paymentConfig: paymentConfig ? { encrypted: encrypt(paymentConfig) } : undefined,
      emailConfig: emailConfig ? { encrypted: encrypt(emailConfig) } : undefined,
      courierConfig: courierConfig ? { encrypted: encrypt(courierConfig) } : undefined,
      storageConfig: storageConfig ? { encrypted: encrypt(storageConfig) } : undefined,
      aiConfig: aiConfig ? { encrypted: encrypt(aiConfig) } : undefined,
    },
  });

  const updatedStorage = config.storageConfig as { encrypted?: string } | null;
  const updatedPayment = config.paymentConfig as { encrypted?: string } | null;
  const updatedEmail = config.emailConfig as { encrypted?: string } | null;
  const updatedCourier = config.courierConfig as { encrypted?: string } | null;
  const updatedAi = config.aiConfig as { encrypted?: string } | null;
  const dec = (v: { encrypted?: string } | null) => (v?.encrypted ? (decrypt<Record<string, unknown>>(v.encrypted) ?? null) : null);
  const beforeSettings = { ...existing, paymentConfig: priorPayment, emailConfig: priorEmail, courierConfig: priorCourier, storageConfig: priorStorage, aiConfig: priorAi };
  const afterSettings = { ...beforeSettings, ...input, paymentConfig: paymentConfig ?? priorPayment, emailConfig: emailConfig ?? priorEmail, courierConfig: courierConfig ?? priorCourier, storageConfig: storageConfig ?? priorStorage, aiConfig: aiConfig ?? priorAi };
  await recordActivity(req, "UPDATE_SETTINGS", "Settings", undefined, beforeSettings, afterSettings);
  res.json({
    ...config,
    featureFlags: { ...defaultFeatureFlags, ...((config.featureFlags as Record<string, boolean> | null) ?? {}) },
    paymentConfig: req.user?.role === "ADMIN" ? maskSecrets(dec(updatedPayment)) : null,
    emailConfig: req.user?.role === "ADMIN" ? maskSecrets(dec(updatedEmail)) : null,
    courierConfig: req.user?.role === "ADMIN" ? maskSecrets(dec(updatedCourier)) : null,
    storageConfig: req.user?.role === "ADMIN" ? maskSecrets(dec(updatedStorage)) : null,
    aiConfig: req.user?.role === "ADMIN" ? maskSecrets(dec(updatedAi)) : null,
  });
});

app.get("/api/admin/config", requireAuth, requireRole("ADMIN", "STAFF"), async (req, res) => {
  const isAdmin = req.user?.role === "ADMIN";
  const config = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" } });
  if (!config) return res.status(404).json({ error: "Store is not configured" });
  const encrypted = config.paymentConfig as { encrypted?: string } | null;
  const payments = encrypted?.encrypted ? (decrypt<PaymentSettings>(encrypted.encrypted) ?? {}) : {};
  const storage = config.storageConfig as { encrypted?: string } | null;
  const storageDecrypted = storage?.encrypted ? (decrypt<Record<string, unknown>>(storage.encrypted) ?? null) : null;
  const email = config.emailConfig as { encrypted?: string } | null;
  const emailDecrypted = email?.encrypted ? (decrypt<Record<string, unknown>>(email.encrypted) ?? null) : null;
  const courier = config.courierConfig as { encrypted?: string } | null;
  const courierDecrypted = courier?.encrypted ? (decrypt<Record<string, unknown>>(courier.encrypted) ?? null) : null;
  const ai = config.aiConfig as { encrypted?: string } | null;
  const aiDecrypted = ai?.encrypted ? (decrypt<Record<string, unknown>>(ai.encrypted) ?? null) : null;
  res.json({
    ...config,
    featureFlags: { ...defaultFeatureFlags, ...((config.featureFlags as Record<string, boolean> | null) ?? {}) },
    paymentConfig: isAdmin ? maskSecrets(payments) : null,
    emailConfig: isAdmin ? maskSecrets(emailDecrypted) : null,
    courierConfig: isAdmin ? maskSecrets(courierDecrypted) : null,
    storageConfig: isAdmin ? maskSecrets(storageDecrypted) : null,
    aiConfig: isAdmin ? maskSecrets(aiDecrypted) : null,
    emailConfigured: Boolean(config.emailConfig),
    courierConfigured: Boolean(config.courierConfig),
    storageConfigured: Boolean(config.storageConfig),
    aiConfigured: Boolean(config.aiConfig),
  });
});

app.get("/api/admin/config/reveal/:scope/:field", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const allow: Record<string, string[]> = {
    payments: ["bkash.appKey", "bkash.appSecret", "bkash.username", "bkash.password", "nagad.privateKey", "sslcommerz.storePassword"],
    email: ["pass"],
    courier: ["steadfast.apiKey", "steadfast.secretKey", "pathao.apiToken", "pathao.refreshToken", "pathao.clientSecret", "pathao.password", "redx.apiKey", "carrybee.clientSecret", "carrybee.clientContext"],
    storage: ["secretAccessKey"],
  };
  const scope = String(req.params.scope);
  const field = String(req.params.field);
  const path = field.replaceAll("-", ".");
  if (!allow[scope]?.includes(path)) return res.status(404).json({ error: "Secret field not found" });
  const columns: Record<string, string> = { payments: "paymentConfig", email: "emailConfig", courier: "courierConfig", storage: "storageConfig" };
  const config = await prisma.storeConfig.findUnique({ where: { id: "store-config-singleton" }, select: { [columns[scope]]: true } });
  const encrypted = (config as Record<string, { encrypted?: string } | null> | null)?.[columns[scope]];
  const data = encrypted?.encrypted ? decrypt<Record<string, unknown>>(encrypted.encrypted) : null;
  const value = path.split(".").reduce<unknown>((node: unknown, key: string) => node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined, data);
  if (typeof value !== "string" || !value) return res.status(404).json({ error: "No saved secret" });
  res.set("Cache-Control", "no-store").json({ value });
});

app.post("/api/admin/test-email", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const parsed = z.object({ to: z.string().email().max(200) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: "Invalid recipient email" });
  try {
    await sendTestMail(parsed.data.to);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Could not send test email" });
  }
});

app.get("/api/admin/failed-emails", requireAuth, requireRole("ADMIN"), async (_req, res) => {
  res.json(
    await prisma.failedEmail.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
      select: { id: true, to: true, subject: true, error: true, attempts: true, createdAt: true },
    }),
  );
});

app.post("/api/admin/failed-emails/:id/resend", requireAuth, requireRole("ADMIN"), async (req, res) => {
  const row = await prisma.failedEmail.findUnique({ where: { id: String(req.params.id) } });
  if (!row) return res.status(404).json({ error: "Failed email not found" });
  try {
    await resendStoredEmail(row.to, row.subject, row.html);
  } catch (err) {
    return res.status(502).json({ error: err instanceof Error ? err.message : "Could not resend email" });
  }
  await prisma.failedEmail.delete({ where: { id: row.id } });
  res.json({ ok: true });
});

app.delete("/api/admin/failed-emails/:id", requireAuth, requireRole("ADMIN"), async (req, res) => {
  await prisma.failedEmail.delete({ where: { id: String(req.params.id) } });
  res.status(204).end();
});

const abandonedCheckoutCleanup = async () => {
  try {
    const cutoff = new Date(Date.now() - 30 * 86400000);
    let removed = 0;
    while (true) {
      const expired = await prisma.abandonedCheckout.findMany({ where: { updatedAt: { lt: cutoff } }, select: { sessionId: true }, take: 500 });
      if (!expired.length) break;
      const result = await prisma.abandonedCheckout.deleteMany({ where: { sessionId: { in: expired.map((row) => row.sessionId) }, updatedAt: { lt: cutoff } } });
      removed += result.count;
      console.info(`[checkout cleanup] removed ${removed} expired sessions so far`);
      if (expired.length < 500) break;
    }
  } catch (error) {
    console.error("abandoned checkout cleanup failed:", error instanceof Error ? error.message : error);
  }
};

let backgroundJobsStarted = false;
function restoreMaintenanceActive() {
  try {
    const database = decodeURIComponent(new URL(process.env.DATABASE_URL ?? "").pathname.slice(1));
    const safe = database.replace(/[^A-Za-z0-9_-]/g, "_");
    const lockRoot = process.env.RESTORE_STATE_DIR || join(tmpdir(), "store-app-restore-locks");
    return Boolean(database) && (existsSync(join(lockRoot, `${safe}.json`)) || existsSync(join(lockRoot, "backup-maintenance.json")));
  } catch { return false; }
}
export function startBackgroundJobs() {
  if (backgroundJobsStarted) return;
  backgroundJobsStarted = true;
  void recoverStaleBackupJobs();
  const pushSweepTimer = setInterval(() => { if (!restoreMaintenanceActive()) void notifyAdminBacklogAndStock(); }, 15 * 60 * 1000);
  const checkoutCleanupTimer = setInterval(() => { if (!restoreMaintenanceActive()) void abandonedCheckoutCleanup(); }, 24 * 60 * 60 * 1000);
  pushSweepTimer.unref();
  checkoutCleanupTimer.unref();
  if (!restoreMaintenanceActive()) void abandonedCheckoutCleanup();
}


// --- Courier webhooks (audit item 5) ---
// Steadfast: Authorization Bearer token + X-Signature HMAC-SHA256(raw body) + Idempotency-Key (official webhook page).
// Pathao: webhook secret; integration handshake must return 202 + X-Pathao-Merchant-Webhook-Integration-Secret header (official panel).
// RedX: callback POST tracking_number/status (official developer page; no signature documented -> optional shared secret header).
// CarryBee: X-Carrybee-Webhook-Signature header (official events page; algorithm not documented -> shared-secret compare + optional HMAC).
const COURIER_STATUS_RANK: Record<string, number> = { pending: 1, pickup_pending: 1, created: 1, in_transit: 2, delivery_in_progress: 2, ready_for_delivery: 2, assigned_for_delivery: 2, agent_hold: 2, hold: 2, partial_delivered: 3, partial_delivery: 3, delivered: 4, paid: 4, cancelled: 4, returned: 4 };
async function ensureWebhookTables() {
  await prisma.$executeRawUnsafe("CREATE TABLE IF NOT EXISTS courier_webhook_events (id VARCHAR(64) PRIMARY KEY, courier VARCHAR(32) NOT NULL, event_key VARCHAR(191) NOT NULL, status VARCHAR(64) NULL, payload JSON NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), UNIQUE KEY uq_courier_event (courier, event_key))");
  await prisma.$executeRawUnsafe("CREATE TABLE IF NOT EXISTS error_logs (id VARCHAR(64) PRIMARY KEY, route VARCHAR(255) NULL, message TEXT NULL, stack TEXT NULL, created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))");
}
async function recordErrorLog(route: string, error: unknown) {
  try { await ensureWebhookTables(); await prisma.$executeRaw`INSERT INTO error_logs (id, route, message, stack) VALUES (${randomUUID()}, ${route.slice(0,255)}, ${error instanceof Error ? error.message.slice(0,2000) : String(error).slice(0,2000)}, ${error instanceof Error ? (error.stack ?? "").slice(0,4000) : null})`; } catch { /* never break request */ }
}
function safeEqual(a: string, b: string) { const x = Buffer.from(a); const y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); }
async function handleCourierWebhook(courier: string, req: express.Request, res: express.Response) {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const config = await loadCourierConfig().catch(() => ({} as CourierConfigShape));
  const secret = String((config as Record<string, Record<string, unknown>>)[courier]?.webhookSecret ?? "");
  const raw = (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(body));
  if (courier === "pathao" && body.event === "webhook_integration") {
    res.setHeader("X-Pathao-Merchant-Webhook-Integration-Secret", "f3992ecc-59da-4cbe-a049-a13da2018d51");
    return res.status(202).json({ ok: true });
  }
  if (secret) {
    let verified = false;
    if (courier === "steadfast") {
      const sig = String(req.get("x-signature") ?? "");
      const expected = createHmac("sha256", secret).update(raw).digest("hex");
      verified = safeEqual(sig, expected) || safeEqual(String(req.get("authorization") ?? ""), `Bearer ${secret}`);
    } else if (courier === "carrybee") {
      const sig = String(req.get("x-carrybee-webhook-signature") ?? "");
      verified = safeEqual(sig, secret) || safeEqual(sig, createHmac("sha256", secret).update(raw).digest("hex"));
    } else {
      const provided = String(req.get("x-webhook-secret") ?? req.get("x-pathao-merchant-webhook-secret") ?? req.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
      verified = safeEqual(provided, secret);
    }
    if (!verified) return res.status(401).json({ error: "Invalid webhook signature" });
  }
  const tracking = String(body.tracking_number ?? body.consignment_id ?? body.tracking_id ?? body.merchant_order_id ?? body.invoice ?? "");
  const statusRaw = String(body.status ?? body.event ?? body.transfer_status ?? "").toLowerCase().replaceAll("-", "_").replaceAll(" ", "_").replace(/^order\./, "").replaceAll("-", "_");
  const eventKey = String(req.get("idempotency-key") ?? "") || createHash("sha256").update(courier + raw.toString()).digest("hex");
  await ensureWebhookTables();
  try {
    await prisma.$executeRaw`INSERT INTO courier_webhook_events (id, courier, event_key, status, payload) VALUES (${randomUUID()}, ${courier}, ${eventKey.slice(0,191)}, ${statusRaw.slice(0,64)}, ${JSON.stringify(body).slice(0,8000)})`;
  } catch { return res.status(200).json({ ok: true, duplicate: true }); }
  if (tracking && statusRaw) {
    const order = await prisma.order.findFirst({ where: { deletedAt: null, OR: [{ courierTrackingId: tracking }, { id: tracking }] } });
    if (order) {
      const sd = { ...((order.shippingDetails as Record<string, unknown> | null) ?? {}) };
      const prevRank = COURIER_STATUS_RANK[String(sd._courierWebhookStatus ?? "")] ?? 0;
      const nextRank = COURIER_STATUS_RANK[statusRaw] ?? 0;
      if (nextRank >= prevRank) {
        sd._courierWebhookStatus = statusRaw; sd._courierWebhookAt = new Date().toISOString();
        const mapped = statusRaw === "delivered" || statusRaw === "paid" ? "DELIVERED" : statusRaw === "cancelled" ? "CANCELLED" : statusRaw.includes("return") ? "RETURNED" : statusRaw.includes("partial") ? "DELIVERED" : undefined;
        await prisma.$transaction(async (tx) => {
          await tx.order.update({ where: { id: order.id }, data: { shippingDetails: sd as Prisma.InputJsonValue } });
          if (mapped && mapped !== order.status && (ORDER_TRANSITIONS[order.status] ?? []).includes(mapped)) {
            await applyOrderStatusChange(tx, { ...order, shippingDetails: sd }, mapped, statusRaw === "paid" ? "PAID" : undefined, undefined, true);
          }
        }).catch((error) => recordErrorLog(`webhook:${courier}`, error));
      }
    }
  }
  return res.status(200).json({ ok: true });
}
for (const courier of ["steadfast", "pathao", "redx", "carrybee"]) {
  app.post(`/api/webhooks/${courier}`, (req, res) => { void handleCourierWebhook(courier, req, res).catch(async (error) => { await recordErrorLog(`webhook:${courier}`, error); res.status(500).json({ error: "Webhook processing failed" }); }); });
}

registerBackupRoutes(app, recordActivity);

app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(error);
  void recordErrorLog(`${req.method} ${req.path}`, error);
  res.status(500).json({ error: "Internal server error" });
});

export default app;
