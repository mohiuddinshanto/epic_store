"use client";

import { Button, Dropdown, DropdownItem, DropdownMenu, DropdownTrigger, Input, Select, SelectItem, Switch, Textarea } from "@heroui/react";
import Link from "next/link";
import { FormEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import toast from "react-hot-toast";
import { AdminSkeleton } from "./skeletons";
import { RichTextEditor } from "./rich-text";
import { TrackingSettingsTabs } from "./tracking-settings";
import { BackupPanel } from "./backup-panel";
import { productUrl } from "../lib/product-url";
import { displayOrderSourceMedium, type OrderSourceSnapshot } from "../api/order-source";
import { FiArrowDown, FiArrowUp, FiBell, FiBox, FiCheck, FiChevronDown, FiChevronRight, FiChevronsLeft, FiClock, FiCopy, FiDollarSign, FiEdit2, FiEye, FiEyeOff, FiExternalLink, FiGrid, FiHome, FiImage, FiLayers, FiLoader, FiMail, FiMessageCircle, FiMoon, FiMoreHorizontal, FiPackage, FiPauseCircle, FiPhone, FiPlus, FiPrinter, FiRefreshCw, FiSearch, FiSend, FiSettings, FiShoppingCart, FiShuffle, FiStar, FiSun, FiTag, FiTrash2, FiTruck, FiUpload, FiUser, FiX, FiCreditCard, FiActivity } from "react-icons/fi";

const apiUrl = "";

const productInputClassNames = {
  inputWrapper: "bg-white border border-slate-300 shadow-none dark:!bg-zinc-900 dark:!border-zinc-700",
  innerWrapper: "!border-0 !outline-none !ring-0 !shadow-none !bg-transparent",
  input: "!border-0 !outline-none !ring-0 !shadow-none !bg-transparent text-slate-900 dark:!text-zinc-100 placeholder:text-slate-400 dark:placeholder:!text-zinc-400 focus:!border-0 focus:!outline-none focus:!ring-0 focus:!shadow-none focus-visible:!border-0 focus-visible:!outline-none focus-visible:!ring-0 focus-visible:!shadow-none",
};

const adminText = (value: string) => value;

type PromoBannerDef = {
  enabled?: boolean;
  badge?: string;
  title?: string;
  accent?: string;
  subtitle?: string;
  buttonLabel?: string;
  buttonLink?: string;
  image?: string;
};

type TrustBadgeDef = {
  enabled?: boolean;
  icon?: string;
  title?: string;
  subtitle?: string;
};

type HomePageConfigShape = {
  sections: HomeSectionDef[];
  homepageCategories?: HomepageCategoriesSettings;
  layout?: "classic" | "catalog";
  sectionVisibility?: Partial<Record<"hero" | "categories" | "products" | "collections" | "trust" | "promos" | "announcement", boolean>>;
  categories?: CategoryDisplay & { eyebrow?: string; title?: string; accent?: string; countLabel?: string };
  popularProducts?: { eyebrow?: string; title?: string; limit?: number; mode?: "slider" | "grid"; auto?: boolean };
  promoBanners?: PromoBannerDef[];
  trustBadges?: TrustBadgeDef[];
  testimonials?: {
    enabled?: boolean;
    eyebrow?: string;
    title?: string;
    accent?: string;
    subtitle?: string;
    items?: { init?: string; image?: string; name?: string; role?: string; quote?: string; rating?: number }[];
  };
  footer?: {
    enabled?: boolean;
    brand?: string;
    logo?: string | null;
    slogan?: string;
    social?: { facebook?: string; youtube?: string; instagram?: string; whatsapp?: string; phone?: string };
    showCategories?: boolean;
    categoryTitle?: string;
    categoryLimit?: number;
    categories?: { label?: string; url?: string }[];
    contactTitle?: string;
    contact?: { address?: string; phone?: string; email?: string };
    copyright?: string;
    credit?: string;
    links?: { label?: string; url?: string }[];
  };
};

type HomepageCategoryEntry = {
  categoryId: string;
  visible: boolean;
  productLimit?: number | null;
  displayStyle?: "grid" | "slider" | "loop";
  auto?: boolean;
  loop?: boolean;
  seconds?: number;
  pagination?: boolean;
  perView?: { mobile: number; tablet: number; desktop: number };
};

type HomepageCategoriesSettings = {
  mode: "manual" | "automatic";
  defaultProductLimit: number | null;
  defaultDisplayStyle: "grid" | "slider" | "loop";
  defaultAuto: boolean;
  defaultLoop: boolean;
  defaultSeconds: number;
  defaultPagination: boolean;
  defaultPerView: { mobile: number; tablet: number; desktop: number };
  defaultOrder: "alphabetical" | "newest";
  categories: HomepageCategoryEntry[];
};

type Config = {
  storeName: string;
  themeSettings?: { primaryColor?: string; secondaryColor?: string; font?: string };
  featureFlags: { cod: boolean; reviews: boolean; wishlist: boolean; coupons: boolean; addToCart: boolean; checkoutEmail: boolean; bottomNav: boolean; productCallButton?: boolean; productWhatsappButton?: boolean; treatFacebookTrafficAsPaid?: boolean; attributeSelection?: "card" | "checkout" };
  paymentConfig?: {
    bkash?: { enabled: boolean; mode?: string; callbackUrl?: string; appKey?: string; appSecret?: string; username?: string; password?: string };
    nagad?: { enabled: boolean; mode?: string; callbackUrl?: string; merchantId?: string; merchantNumber?: string; privateKey?: string };
    sslcommerz?: { enabled: boolean; mode?: string; callbackUrl?: string; sandbox?: boolean; storeId?: string; storePassword?: string };
  };
  emailConfig?: { host: string; port: number; user: string; pass: string; fromEmail: string };
  checkoutForm?: Record<string, { enabled?: boolean; required?: boolean; label?: string; placeholder?: string; width?: "half" | "full" }> | null;
  shippingConfig?: {
    options?: { id?: string; name?: string; charge?: number }[];
  };
  courierConfig?: {
    steadfast?: { enabled: boolean; apiKey?: string; secretKey?: string };
    pathao?: { enabled: boolean; mode?: "sandbox" | "live"; apiToken?: string; refreshToken?: string; storeId?: number; defaultWeightKg?: number };
    redx?: { enabled: boolean; mode?: "sandbox" | "live"; apiKey?: string; pickupStoreId?: number; defaultWeightGrams?: number; isClosedBox?: boolean };
    carrybee?: { enabled: boolean; mode?: "sandbox" | "live"; clientId?: string; clientSecret?: string; clientContext?: string; storeId?: string; defaultWeightGrams?: number; isClosedBox?: boolean };
  };
  aiConfig?: { provider: string; apiKey: string; systemPromptOverride?: string };
  emailConfigured: boolean;
  courierConfigured: boolean;
  storageConfigured: boolean;
  storageConfig?: {
    provider: "local" | "hostinger-object-storage";
    folderPath?: string;
    publicBaseUrl?: string;
    endpoint?: string;
    region?: string;
    bucket?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
  };
  enableIpLimit: boolean;
  cooldownMinutes: number;
  marketingPixels?: { googleAnalyticsId?: string; metaPixelId?: string; tiktokPixelId?: string; gtmId?: string };
  chatConfig?: { enabled?: boolean; whatsapp?: { enabled?: boolean; number?: string; template?: string }; messenger?: { enabled?: boolean; url?: string }; phone?: string };
  homePageConfig?: HomePageConfigShape;
  heroBannerConfig?: HeroBannerConfig | null;
  navigationConfig?: { menus: { id: string; label: string; location: string; items: MenuItem[] }[] };
};

type HomeSectionDef = {
  id: string;
  title?: string;
  categoryIds: string[];
  mode: "carousel" | "grid" | "responsive" | "infinite";
  productLimit?: number;
  auto: boolean;
  seconds: number;
  perView: { mobile: number; tablet: number; desktop: number };
  pagination: boolean;
  loop: boolean;
  showViewAll: boolean;
};

type HeroBannerConfig = {
  enabled?: boolean;
  image?: string | null;
  badge?: string | null;
  title?: string | null;
  accent?: string | null;
  subtitle?: string | null;
  buttonLabel?: string | null;
  buttonLink?: string | null;
  secondaryLabel?: string | null;
  secondaryLink?: string | null;
  announceEnabled?: boolean;
  announceText?: string | null;
  announceBadge?: string | null;
  announceLinkLabel?: string | null;
  announceLink?: string | null;
  seconds?: number;
  trendingPill?: {
    enabled?: boolean;
    topText?: string | null;
    bottomText?: string | null;
  };
  slides?: {
    id: string;
    image?: string | null;
    badge?: string | null;
    title?: string | null;
    accent?: string | null;
    subtitle?: string | null;
    buttonLabel?: string | null;
    buttonLink?: string | null;
    secondaryLabel?: string | null;
    secondaryLink?: string | null;
  }[];
};

type ProductImageDetail = {
  id: string;
  url: string;
  altText: string | null;
  title: string | null;
  sortOrder: number;
  isFeatured: boolean;
};

type AttributeValue = { id: string; value: string; colorSwatch?: string | null; image?: string | null };

type ProductAttribute = { id: string; name: string; values: AttributeValue[] };

type VariationAttributeLink = {
  id?: string;
  attributeId: string;
  attribute?: { id: string; name: string };
  valueId: string;
  value?: AttributeValue;
};

type Variation = {
  id: string;
  name: string;
  sku: string | null;
  price: string;
  salePrice: string | null;
  stock: number;
  manageStock: boolean;
  weight: string | null;
  image: string | null;
  gallery: string[] | null;
  description: string | null;
  status: "active" | "disabled";
  isDefault: boolean;
  attributes: VariationAttributeLink[];
};

type Product = {
  id: string;
  name: string;
  slug: string;
  description: string;
  longDescription?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  categoryId: string;
  categoryLinks?: { categoryId: string }[];
  price: string;
  salePrice: string | null;
  weight?: string | null;
  stock: number;
  manageStock?: boolean;
  sku?: string | null;
  productType?: "SIMPLE" | "VARIABLE";
  images: string[];
  imagesDetails?: ProductImageDetail[];
  attributes?: ProductAttribute[];
  variations?: (Variation & { id: string })[];
  defaultVariationId?: string | null;
  variants?: { id: string; name: string; values: { id: string; value: string; image?: string }[] }[];
  variationImages?: Record<string, string>;
  isActive: boolean;
  showOnHome: boolean;
  category: { name: string };
};

type Order = {
  id: string;
  status: string;
  totalAmount: string;
  createdAt: string;
  paymentStatus: string;
  customerId: string | null;
  shippingDetails: { name?: string; phone?: string; email?: string; address?: string; district?: string; division?: string; shippingOptionName?: string; sfStatus?: string; sfSyncedAt?: string; sfConsignmentId?: string; sfTrackingCode?: string; pathaoStatus?: string; pathaoStatusSlug?: string; pathaoSyncedAt?: string; pathaoConsignmentId?: string; redxStatus?: string; redxSyncedAt?: string; redxTrackingId?: string; carrybeeStatus?: string; carrybeeSyncedAt?: string; carrybeeConsignmentId?: string; _source?: OrderSourceSnapshot } | null;
  orderItems?: { name: string; qty: number; price: number; sku?: string }[];
  subtotal?: string;
  shippingCharge?: string;
  discountAmount?: string | null;
  coupon?: { code: string } | null;
  courierName?: string;
  courierTrackingId?: string;
  ipAddress?: string;
  customerPhone?: string | null;
  duplicateCount?: number;
  riskCount?: number;
  followUpAt?: string | null;
  updatedAt?: string;
};

type Category = { id: string; name: string; slug: string; image?: string | null; parentId?: string | null; subCategories?: Category[]; _count?: { products?: number } };
type MenuItem = { id: string; label: string; type: "category" | "custom"; categoryId?: string; href?: string; children: MenuItem[] };
type Coupon = { id: string; code: string; type: string; value: string; minSpend?: string; usedCount: number; isActive: boolean };
type Review = { id: string; rating: number; comment?: string; isApproved: boolean; product: { name: string }; user: { name: string; email: string } };
type StaffUser = { id: string; name: string; email: string; staffType: string; allowedCategories?: string };

const money = (value: number | string) => "৳ " + Number(value).toLocaleString("en-BD");

const bdWa = (value?: string | null) => { const digits = String(value ?? "").replace(/\D/g, ""); const local = digits.startsWith("880") ? `0${digits.slice(3)}` : digits; return /^01[3-9]\d{8}$/.test(local) ? `880${local.slice(1)}` : ""; };

// The session now travels in an httpOnly cookie. The second argument is kept
// (and ignored) so the hundreds of existing call sites stay unchanged.
const api = (path: string, _token?: string, init?: RequestInit) =>
  fetch(apiUrl + path, {
    cache: "no-store",
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });

const STATUS_COLORS: Record<string, string> = {
  PENDING: "bg-amber/10 text-amber",
  HOLD: "bg-violet-500/10 text-violet-500",
  CONFIRMED: "bg-primary/10 text-primary",
  IN_COURIER: "bg-indigo-500/10 text-indigo-500",
  SHIPPED: "bg-blue-500/10 text-blue-500",
  DELIVERED: "bg-emerald/10 text-emerald",
  CANCELLED: "bg-rose-100 dark:bg-rose-500/10 text-rose-500",
};

const statusPill = (status: string) => STATUS_COLORS[status] ?? "bg-gray-100 dark:bg-white/8 text-gray-500 dark:text-slate-400";

const STATUS_LABEL: Record<string, string> = {
  PENDING: "Pending",
  HOLD: "Hold",
  CONFIRMED: "Confirmed",
  PACKED: "Packed",
  IN_COURIER: "In Courier",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  RETURNED: "Returned",
  EXCHANGE: "Exchange",
};

type Section = "overview" | "products" | "media" | "categories" | "orders" | "coupons" | "reviews" | "staff" | "activity" | "backups" | "home" | "banner" | "menu" | "marketing" | "features" | "payments" | "delivery" | "checkout" | "storage" | "reports" | "courier" | "email" | "account";
type NavigationTarget = Section | "incomplete-checkouts";
type AdminLocation = { section: Section; view?: "incomplete-checkouts" };

const NAV: { key: Section; label: string; icon: string }[] = [
  { key: "reports", label: "Reports", icon: "chart" },
  { key: "overview", label: "Overview", icon: "◈" },
  { key: "products", label: "Products", icon: "▦" },
  { key: "media", label: "Media Library", icon: "▧" },
  { key: "categories", label: "Categories", icon: "▤" },
  { key: "orders", label: "Orders", icon: "☞" },
  { key: "coupons", label: "Coupons", icon: "%" },
  { key: "reviews", label: "Reviews", icon: "★" },
  { key: "staff", label: "Staff Team", icon: "◉" },
  { key: "activity", label: "Activity Log", icon: "clock" },
  { key: "backups", label: "Backups", icon: "archive" },
  { key: "home", label: "Homepage Settings", icon: "⌂" },
  { key: "banner", label: "Hero Banner", icon: "▰" },
  { key: "menu", label: "Menu Builder", icon: "☰" },
  { key: "marketing", label: "Pixels & Chat", icon: "⚡" },
  { key: "features", label: "Store Features", icon: "⊕" },
  { key: "payments", label: "Payments", icon: "-" },
  { key: "delivery", label: "Delivery", icon: "◫" },
  { key: "checkout", label: "Checkout Form", icon: "▤" },
  { key: "storage", label: "Storage", icon: "▣" },
  { key: "courier", label: "Courier", icon: "◫" },
  { key: "email", label: "Email", icon: "✉" },
  { key: "account", label: "My Account", icon: "◉" },
];

const NAV_GROUPS: { id: string; label: string; icon: string; subsections: { label?: string; items: NavigationTarget[] }[] }[] = [
  { id: "reports", label: "Reports", icon: "chart", subsections: [{ items: ["reports"] }] },
  { id: "home", label: "Home", icon: "◈", subsections: [{ items: ["overview"] }] },
  { id: "orders", label: "Orders", icon: "☞", subsections: [{ items: ["orders", "incomplete-checkouts", "reviews"] }] },
  { id: "products", label: "Products", icon: "▦", subsections: [{ items: ["products", "categories", "media", "coupons"] }] },
  { id: "design", label: "Store Design", icon: "⌂", subsections: [{ items: ["home", "banner", "menu"] }] },
  { id: "marketing", label: "Marketing", icon: "⚡", subsections: [{ items: ["marketing"] }] },
  { id: "settings", label: "Settings", icon: "⚙", subsections: [
    { label: "General", items: ["features", "checkout"] },
    { label: "Delivery & Payments", items: ["delivery", "courier", "email", "payments"] },
    { label: "System", items: ["storage", "backups", "staff", "activity", "account"] },
  ] },
];

const ADMIN_NAV_ICONS: Record<string, React.ComponentType<{ className?: string; size?: number }>> = { overview: FiGrid, orders: FiShoppingCart, products: FiPackage, categories: FiLayers, media: FiImage, coupons: FiTag, reviews: FiStar, staff: FiUser, activity: FiActivity, backups: FiBox, home: FiGrid, banner: FiImage, menu: FiLayers, marketing: FiMessageCircle, features: FiSettings, payments: FiCreditCard, delivery: FiTruck, checkout: FiCheck, storage: FiBox, "incomplete-checkouts": FiClock };

const destinationSection = (target: NavigationTarget): Section => target === "incomplete-checkouts" ? "orders" : target;
const destinationLabel = (target: NavigationTarget) => target === "incomplete-checkouts" ? "Incomplete Checkouts" : NAV.find((item) => item.key === target)?.label ?? target;
const groupForSection = (section: Section) => NAV_GROUPS.find((group) => group.subsections.some((subsection) => subsection.items.some((item) => destinationSection(item) === section)))?.id ?? "home";

function readAdminLocation(): AdminLocation {
  if (typeof window === "undefined") return { section: "overview" };
  const query = new URLSearchParams(window.location.search);
  const fromUrl = (query.get("orderId") ? "orders" : query.get("section")) as Section | null;
  const section = fromUrl && NAV.some((item) => item.key === fromUrl) ? fromUrl : (() => {
    const hash = window.location.hash.replace(/^#/, "") as Section;
    if (NAV.some((item) => item.key === hash)) return hash;
    try {
      const saved = localStorage.getItem("epic-admin-section") as Section | null;
      return saved && NAV.some((item) => item.key === saved) ? saved : "overview";
    } catch { return "overview"; }
  })();
  return { section, ...(section === "orders" && query.get("view") === "incomplete-checkouts" ? { view: "incomplete-checkouts" as const } : {}) };
}

const title = (section: Section) => NAV.find((n) => n.key === section)?.label ?? "";

function DatePresetButtons({ value, onChange, language = "en" }: { value: string; onChange: (value: string) => void; language?: "en" | "bn" }) {
  const options = [["all", "All"], ["today", "Today"], ["yesterday", "Yesterday"], ["7days", "Last 7 days"], ["month", "This month"], ["custom", "Custom"]];
  return <div role="group" aria-label="Date presets" className="flex max-w-full gap-1 overflow-x-auto rounded-xl bg-gray-100 p-1 dark:bg-white/5">{options.map(([key, label]) => <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)} className={`min-h-11 shrink-0 rounded-lg px-3 text-xs font-semibold ${value === key ? "bg-white text-primary shadow-sm dark:bg-white/10" : "text-gray-600 dark:text-slate-300"}`}>{adminText(label)}</button>)}</div>;
}

// STAFF sub-role split. ADMIN (or legacy staff with no staffType) sees every
// section; each manager only sees the sections its API permissions allow.
const STAFF_SECTIONS: Record<string, Section[]> = {
  ORDER_MANAGER: ["overview", "orders", "reports", "delivery", "categories", "reviews", "account"],
  PRODUCT_MANAGER: ["overview", "products", "media", "categories", "reviews", "home", "banner", "menu", "account"],
};

const categoryOptions = (categories: Category[]) =>
  categories
    .filter((c) => !c.parentId)
    .flatMap((c) => [c, ...(c.subCategories ?? categories.filter((s) => s.parentId === c.id))]);

const slugFromName = (name: string) =>
  name.normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/(^-|-$)/g, "");

export function AdminPanel() {

  const [adminTheme, setAdminTheme] = useState<"light" | "dark">("light");
  const [globalQuery, setGlobalQuery] = useState("");
  const [globalResults, setGlobalResults] = useState<{ type: string; id: string; title: string; subtitle: string }[]>([]);
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false);
  const [selectedGlobalResult, setSelectedGlobalResult] = useState<{ type: string; id: string; title: string; subtitle: string } | null>(null);
  const tr = (value: string) => adminText(value);
  const [token, setToken] = useState("");
  const [openOrderId, setOpenOrderId] = useState<string | null>(() => typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("orderId"));
  const [config, setConfig] = useState<Config | null>(null);
  const [saving, setSaving] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [settingsSaveError, setSettingsSaveError] = useState("");
  const [trackingRevision, setTrackingRevision] = useState(0);
  const [pendingReviewCount, setPendingReviewCount] = useState(0);
  const [location, setLocation] = useState<AdminLocation>(() => readAdminLocation());
  const section = location.section;
  const [expandedGroups, setExpandedGroups] = useState<string[]>(() => NAV_GROUPS.map((group) => group.id));
  const [moreOpen, setMoreOpen] = useState(false);
  const [addProductSignal, setAddProductSignal] = useState(0);
  useEffect(() => {
    try {
      localStorage.setItem("epic-admin-section", location.section);
    } catch {}
  }, [location.section]);
  const [collapsed, setCollapsed] = useState(() => { try { return localStorage.getItem("epic-admin-sidebar-collapsed") === "1"; } catch { return false; } });
  const [showPassword, setShowPassword] = useState(false);
  const [checking, setChecking] = useState(false);
  const [staffScope, setStaffScope] = useState<{ role: string; staffType: string | null } | null>(null);

  useEffect(() => {
    const storedTheme = localStorage.getItem("epic-admin-theme");
    const preference = storedTheme === "dark" || storedTheme === "light" ? storedTheme : (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    setAdminTheme(preference);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", adminTheme === "dark");
    localStorage.setItem("epic-admin-theme", adminTheme);
  }, [adminTheme]);
  useEffect(() => {
    if (!token || globalQuery.trim().length < 2) { setGlobalResults([]); return; }
    const timer = window.setTimeout(() => api(`/api/admin/search?q=${encodeURIComponent(globalQuery.trim())}`, token).then(async (response) => {
      if (!response.ok) throw new Error("Search failed");
      const result = await response.json(); setGlobalResults(result.items ?? []);
    }).catch(() => toast.error("Search failed; try again")), 250);
    return () => window.clearTimeout(timer);
  }, [globalQuery, token]);

  const visibleNav = useMemo(() => {
    if (!staffScope || staffScope.role === "ADMIN") return NAV;
    const allowed = staffScope.staffType ? STAFF_SECTIONS[staffScope.staffType] : ["overview"];
    return NAV.filter((n) => !["activity", "backups", "payments", "storage", "staff", "courier", "email"].includes(n.key) && allowed.includes(n.key));
  }, [staffScope]);

  const visibleGroups = useMemo(() => NAV_GROUPS.map((group) => ({
    ...group,
    subsections: group.subsections.map((subsection) => ({ ...subsection, items: subsection.items.filter((item) => visibleNav.some((navItem) => navItem.key === destinationSection(item))) })).filter((subsection) => subsection.items.length),
  })).filter((group) => group.subsections.length), [visibleNav]);

  function navigateTo(target: NavigationTarget, options: { replace?: boolean } = {}) {
    if (settingsDirty && typeof window !== "undefined" && !window.confirm("You have unsaved changes. Leave this settings page and discard them?")) return;
    if (settingsDirty) setSettingsDirty(false);
    const next: AdminLocation = target === "incomplete-checkouts" ? { section: "orders", view: "incomplete-checkouts" } : { section: target };
    setLocation(next);
    setMoreOpen(false);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("section", next.section);
      if (next.view) url.searchParams.set("view", next.view);
      else url.searchParams.delete("view");
      url.hash = next.view ? "incomplete-checkouts" : "";
      window.history[options.replace ? "replaceState" : "pushState"]({ section: next.section, view: next.view }, "", url);
    }
  }

  useEffect(() => {
    const onPopState = () => {
      if (settingsDirty && !window.confirm("You have unsaved changes. Leave this settings page and discard them?")) {
        const current = new URL(window.location.href); current.searchParams.set("section", section); window.history.pushState({ section }, "", current); return;
      }
      if (settingsDirty) setSettingsDirty(false);
      setLocation(readAdminLocation());
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [settingsDirty, section]);

  useEffect(() => {
    if (!settingsDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [settingsDirty]);

  useEffect(() => {
    if (!moreOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") setMoreOpen(false); };
    window.addEventListener("keydown", onKeyDown);
    return () => { document.body.style.overflow = previousOverflow; window.removeEventListener("keydown", onKeyDown); };
  }, [moreOpen]);

  useEffect(() => {
    if (staffScope && !visibleNav.some((n) => n.key === section)) navigateTo("overview", { replace: true });
  }, [staffScope, visibleNav, section]);

  useEffect(() => {
    setChecking(true);
    load().finally(() => setChecking(false));
  }, []);

  async function load() {
    const response = await api("/api/admin/config");
    if (!response.ok) {
      setToken("");
      return;
    }
    setToken("session");
    setConfig(await response.json());
    try {
      const me = await api("/api/auth/me");
      if (me.ok) {
        const data = await me.json();
        setStaffScope({ role: data.user?.role ?? "", staffType: data.user?.staffType ?? null });
      }
    } catch {
      /* role scoping is best-effort; the API still enforces permissions */
    }
  }

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const response = await fetch(apiUrl + "/api/auth/sign-in", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
    });
    const data = await response.json();
    if (!response.ok || (data.user?.role !== "ADMIN" && data.user?.role !== "STAFF"))
      return toast.error("Admin or Staff account required");
    setToken("session");
    load();
  }

  async function save(payload: object) {
    setSaving(true);
    setSettingsSaveError("");
    try {
      const response = await api("/api/admin/config", token, { method: "PATCH", body: JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setConfig(data);
      setSettingsDirty(false);
      if (data.homePageConfig) {
        try {
          localStorage.setItem("epic_home_config", JSON.stringify(data.homePageConfig));
        } catch {}
      }
      toast.success("Settings saved");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not save settings";
      setSettingsSaveError(message);
      toast.error(message);
    } finally {
      setSaving(false);
    }
  }

  const designSections: Section[] = ["home", "banner", "menu"];
  const settingsSections: Section[] = ["features", "checkout", "delivery", "payments", "storage", "staff"];
  const designPageActive = designSections.includes(section);
  const settingsPageActive = settingsSections.includes(section);
  const activeSettingsGroup = NAV_GROUPS.find((group) => group.id === "settings")?.subsections.find((subsection) => subsection.items.includes(section));
  const canManageOrders = visibleNav.some((item) => item.key === "orders");
  const signOut = () => {
    fetch(apiUrl + "/api/auth/sign-out", { method: "POST" }).catch(() => {});
    setToken("");
  };

  if (checking) {
    return <AdminSkeleton />;
  }

  if (!token || !config) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-[#09090f] flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white dark:bg-white/5 rounded-2xl border border-gray-100 dark:border-white/6 p-8 shadow-xl">
          <div className="flex flex-col items-center text-center mb-8">
            <div className="w-14 h-14 rounded-2xl bg-gradient-to-br from-primary to-cyan flex items-center justify-center text-white font-display font-bold text-2xl shadow-lg shadow-primary/30 mb-4">
              A
            </div>
            <h1 className="font-display font-bold text-2xl text-gray-900 dark:text-white">Control Dashboard</h1>
            <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">
              Enter your admin credentials to manage store catalog and orders.
            </p>
          </div>

          <form onSubmit={login} className="flex flex-col gap-4">
            <Input labelPlacement="outside" isRequired name="email" type="email" label="Admin email" placeholder="admin@store.com" />
            <Input labelPlacement="outside" isRequired name="password" type={showPassword ? "text" : "password"} label="Password" placeholder="••••••••"
              endContent={
                <button type="button" aria-label="Toggle password visibility" onClick={() => setShowPassword((v) => !v)} className="cursor-pointer text-gray-400 hover:text-primary transition-colors">
                  {showPassword ? <FiEyeOff size={16} /> : <FiEye size={16} />}
                </button>
              } />
            <Button
              type="submit"
              className="h-11 bg-gradient-to-r from-primary to-indigo-500 text-white font-display font-bold rounded-xl shadow-lg shadow-primary/30 hover:opacity-90 transition-opacity"
            >
              Open Control Dashboard
            </Button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div data-admin-panel className="h-screen flex bg-gray-50 dark:bg-[#09090f]">
      {/* SIDEBAR */}
      <aside
        className={`hidden h-full min-h-0 shrink-0 flex-col border-r border-gray-200 bg-white dark:border-white/5 dark:bg-[#0d0d1a] lg:flex ${collapsed ? "lg:w-16" : "lg:w-64"}`}
      >
        <div className="h-16 flex items-center gap-3 px-4 border-b border-gray-200 dark:border-white/5 shrink-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-primary to-cyan flex items-center justify-center text-white font-display font-bold text-sm shrink-0 shadow-lg shadow-primary/20">
            A
          </div>
          <div className={`flex-1 min-w-0 ${collapsed ? "lg:hidden" : ""}`}>
            <p className="font-display font-bold text-gray-900 dark:text-white text-sm leading-tight truncate">{config.storeName}</p>
            <p className="text-xs text-gray-400 dark:text-slate-500">Admin Control Panel</p>
          </div>
        </div>

        <nav aria-label="Admin navigation" className="flex-1 space-y-2 overflow-y-auto p-2">
          {visibleGroups.map((group) => {
            const active = group.id === groupForSection(section);
            const expanded = expandedGroups.includes(group.id);
            const groupItems = group.subsections.flatMap((subsection) => subsection.items);
            return <section key={group.id} className="rounded-xl">
              <button type="button" aria-expanded={expanded} onClick={() => {
                if (collapsed) setCollapsed(false);
                setExpandedGroups((current) => current.includes(group.id) ? current.filter((id) => id !== group.id) : [...current, group.id]);
              }} className={`grid min-h-11 w-full grid-cols-[16px_minmax(0,1fr)_16px] items-center gap-2 rounded-xl px-3 text-left text-sm font-semibold transition ${active ? "bg-primary/10 text-primary" : "text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-white/5"}`}>
                {(() => { const Icon = ADMIN_NAV_ICONS[group.id] ?? FiGrid; return <Icon className="shrink-0" size={16} aria-hidden="true" />; })()}
                <span className={`min-w-0 truncate ${collapsed ? "lg:hidden" : ""}`}>{group.label}</span>
                <FiChevronDown className={`ml-auto transition ${expanded ? "rotate-180" : ""} ${collapsed ? "lg:hidden" : ""}`} size={14} />
              </button>
              {expanded && !collapsed && <div className="mt-1 space-y-1 pl-3">
                {group.subsections.map((subsection, index) => <div key={`${group.id}-${index}`}>
                  {subsection.label && <p className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-wider text-gray-400">{subsection.label}</p>}
                  {subsection.items.map((target) => {
                    const item = NAV.find((navItem) => navItem.key === target);
                    const current = location.view ? target === location.view : target === section;
                    return <button key={target} type="button" aria-current={current ? "page" : undefined} onClick={() => navigateTo(target)} className={`grid min-h-10 w-full grid-cols-[16px_minmax(0,1fr)] items-center gap-2 rounded-lg px-3 text-left text-sm transition ${current ? "bg-primary/10 font-semibold text-primary" : "text-gray-500 hover:bg-gray-100 hover:text-gray-900 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-white"}`}>
                      {(() => { const Icon = ADMIN_NAV_ICONS[target] ?? ADMIN_NAV_ICONS[destinationSection(target)] ?? FiGrid; return <Icon className="w-4 shrink-0" size={13} aria-hidden="true" />; })()}
                      <span className="flex min-w-0 items-center justify-between gap-2"><span className="truncate">{tr(destinationLabel(target))}</span>{target === "reviews" && pendingReviewCount > 0 && <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-rose-700">{pendingReviewCount}</span>}</span>
                    </button>;
                  })}
                </div>)}
              </div>}
            </section>;
          })}
        </nav>

        <div className="m-2 shrink-0 border-t border-gray-100 dark:border-white/6 pt-2">
          <button
            onClick={() => setCollapsed((v) => { try { localStorage.setItem("epic-admin-sidebar-collapsed", v ? "0" : "1"); } catch {} return !v; })}
            className="w-full flex items-center justify-center gap-2 p-2.5 rounded-xl text-gray-400 dark:text-slate-500 hover:bg-gray-100 dark:hover:bg-white/5 transition-colors text-sm border border-gray-200 dark:border-white/8"
          >
            <FiChevronsLeft className={`transition-transform duration-300 ${collapsed ? "rotate-180" : ""}`} aria-hidden="true" />
            <span className={`text-xs ${collapsed ? "lg:hidden" : ""}`}>Collapse</span>
          </button>
        </div>
      </aside>

      {/* MAIN */}
      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        {/* TOP BAR */}
        <div className="h-16 flex items-center justify-between px-4 sm:px-6 bg-white dark:bg-[#0d0d1a]/80 glass border-b border-gray-200 dark:border-white/5 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="min-w-0">
              <h1 className="font-display font-bold text-base sm:text-lg text-gray-900 dark:text-white truncate">{tr(designPageActive ? "Store Design" : settingsPageActive ? "Settings" : location.view ? "Incomplete Checkouts" : title(section))}</h1>
              <p className="text-xs text-gray-400 dark:text-slate-500 truncate">{config.storeName}</p>
            </div>
          </div>
          <div className="flex min-w-0 items-center gap-2 sm:gap-3">
            <div className="relative hidden w-64 md:block">
              <input aria-label={tr("Search")} type="search" value={globalQuery} onFocus={() => setGlobalSearchOpen(true)} onChange={(event) => { setGlobalQuery(event.target.value); setGlobalSearchOpen(true); }} placeholder={"Search orders, products, customers"} className="h-11 w-full rounded-xl border border-gray-200 bg-gray-50 px-3 text-sm text-gray-900 placeholder:text-gray-500 focus:border-primary focus:outline-none dark:border-white/10 dark:bg-white/5 dark:text-white" />
              {globalSearchOpen && globalQuery.trim().length >= 2 && <div className="absolute right-0 top-12 z-50 max-h-96 w-[min(24rem,90vw)] overflow-y-auto rounded-xl border border-gray-200 bg-white p-2 shadow-xl dark:border-white/10 dark:bg-[#151522]">
                {globalResults.length ? globalResults.map((item) => <button key={`${item.type}:${item.id}`} type="button" onClick={() => { setSelectedGlobalResult(item); setGlobalSearchOpen(false); }} className="flex min-h-14 w-full flex-col items-start justify-center rounded-lg px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-white/8"><span className="text-xs font-bold uppercase text-primary">{item.type}</span><span className="text-sm font-semibold text-gray-900 dark:text-white">{item.title}</span><span className="text-xs text-gray-500 dark:text-slate-400">{item.subtitle}</span></button>) : <p className="p-3 text-sm text-gray-500">{"No results found"}</p>}
              </div>}
            </div>
            <button type="button" className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-gray-200 text-gray-700 dark:border-white/10 dark:text-white md:hidden" aria-label="Open admin search" onClick={() => setGlobalSearchOpen(true)}><FiSearch size={18} /></button>
            <button type="button" onClick={() => setAdminTheme((mode) => mode === "dark" ? "light" : "dark")} aria-label={adminTheme === "dark" ? "Use light theme" : "Use dark theme"} className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border border-gray-200 text-gray-700 dark:border-white/10 dark:text-white">{adminTheme === "dark" ? <FiSun size={18} /> : <FiMoon size={18} />}</button>
            <InstallAdminApp />
            <Button
              className="hidden lg:inline-flex"
              size="sm"
              variant="flat"
              color="danger"
              onPress={signOut}
            >
              {tr("Sign out")}
            </Button>
            <div className="hidden sm:flex items-center gap-2 bg-gray-100 dark:bg-white/5 rounded-xl px-3 py-2">
              <div className="w-6 h-6 rounded-lg bg-gradient-to-br from-violet-500 to-primary flex items-center justify-center text-white text-[10px] font-bold">
                A
              </div>
              <span className="text-xs font-medium text-gray-700 dark:text-slate-300">Admin</span>
            </div>
          </div>
        </div>

        {selectedGlobalResult && <div role="dialog" aria-modal="true" aria-label={`${selectedGlobalResult.type} result`} className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedGlobalResult(null); }}><section className="w-full max-w-lg rounded-2xl bg-white p-5 shadow-2xl dark:bg-[#151522]"><div className="mb-3 flex items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase text-primary">{selectedGlobalResult.type}</p><h2 className="text-lg font-bold text-gray-900 dark:text-white">{selectedGlobalResult.title}</h2></div><button type="button" onClick={() => setSelectedGlobalResult(null)} className="min-h-11 min-w-11 rounded-lg border dark:border-white/10" aria-label="Close search result">×</button></div><p className="break-words text-sm text-gray-600 dark:text-slate-300">{selectedGlobalResult.subtitle}</p><p className="mt-3 break-all text-xs text-gray-400">{selectedGlobalResult.id}</p><button type="button" onClick={() => { if (selectedGlobalResult.type === "order") { setOpenOrderId(selectedGlobalResult.id); navigateTo("orders"); } else if (selectedGlobalResult.type === "product") navigateTo("products"); setSelectedGlobalResult(null); }} className="mt-4 min-h-11 rounded-xl bg-primary px-4 text-sm font-bold text-white">{"Open"}</button></section></div>}
        {globalSearchOpen && <div className="fixed inset-0 z-[90] flex items-start justify-center bg-black/50 p-3 pt-20 md:hidden" onMouseDown={(event) => { if (event.target === event.currentTarget) setGlobalSearchOpen(false); }}><section role="dialog" aria-modal="true" aria-label="Admin search" className="w-full max-w-lg rounded-2xl bg-white p-3 shadow-xl dark:bg-[#151522]"><div className="flex gap-2"><input autoFocus type="search" aria-label={tr("Search")} value={globalQuery} onChange={(event) => setGlobalQuery(event.target.value)} placeholder={"Search orders, products, customers"} className="min-h-11 min-w-0 flex-1 rounded-xl border px-3 text-sm dark:border-white/10 dark:bg-white/5"/><button type="button" aria-label="Close admin search" className="min-h-11 min-w-11 rounded-xl border dark:border-white/10" onClick={() => setGlobalSearchOpen(false)}>×</button></div><div className="mt-2 max-h-[65vh] overflow-y-auto">{globalResults.map((item) => <button key={`${item.type}:${item.id}`} type="button" onClick={() => { setSelectedGlobalResult(item); setGlobalSearchOpen(false); }} className="flex min-h-14 w-full flex-col items-start justify-center rounded-lg px-3 py-2 text-left hover:bg-gray-100 dark:hover:bg-white/8"><span className="text-xs font-bold uppercase text-primary">{item.type}</span><span className="text-sm font-semibold">{item.title}</span><span className="text-xs text-gray-500">{item.subtitle}</span></button>)}</div></section></div>}

        {/* CONTENT */}
        <div onInputCapture={() => { if (settingsPageActive) setSettingsDirty(true); }} onChangeCapture={() => { if (settingsPageActive) setSettingsDirty(true); }} className="flex-1 overflow-y-auto p-4 pb-[calc(7rem+env(safe-area-inset-bottom))] sm:p-6 sm:pb-[calc(7rem+env(safe-area-inset-bottom))] lg:pb-6">
          <AdminOfflineBanner />
          {settingsPageActive && <SetupChecklist config={config} compact={false} trackingRevision={trackingRevision} />}
          {settingsPageActive && settingsDirty && <p role="status" className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">You have unsaved settings changes.</p>}
          {settingsPageActive && settingsSaveError && <p role="alert" className="mb-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">{settingsSaveError}</p>}
          {settingsPageActive && <section className="mb-5 rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/8 dark:bg-white/4"><h2 className="mb-2 text-sm font-bold">Admin notifications</h2><PushNotificationSetup /></section>}
          {designPageActive && <nav aria-label="Store design tabs" role="tablist" className="mb-5 flex flex-wrap gap-2 rounded-2xl border border-gray-100 bg-white p-2 dark:border-white/8 dark:bg-white/4">
            {designSections.map((key) => <button key={key} type="button" role="tab" aria-selected={section === key} onClick={() => navigateTo(key)} className={`min-h-11 flex-1 rounded-xl px-3 text-sm font-semibold ${section === key ? "bg-primary text-white" : "text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-white/8"}`}>{title(key)}</button>)}
          </nav>}
          {settingsPageActive && <div className="mb-5 space-y-2 rounded-2xl border border-gray-100 bg-white p-3 dark:border-white/8 dark:bg-white/4">
            <nav aria-label="Settings sections" role="tablist" className="grid grid-cols-3 gap-2">
              {NAV_GROUPS.find((group) => group.id === "settings")?.subsections.map((subsection) => {
                const first = subsection.items.find((item) => visibleNav.some((navItem) => navItem.key === item));
                if (!first) return null;
                const active = activeSettingsGroup?.label === subsection.label;
                return <button key={subsection.label} type="button" role="tab" aria-selected={active} onClick={() => navigateTo(first)} className={`min-h-11 rounded-xl px-2 text-xs font-semibold sm:text-sm ${active ? "bg-primary text-white" : "text-gray-600 hover:bg-gray-100 dark:text-slate-300 dark:hover:bg-white/8"}`}>{subsection.label}</button>;
              })}
            </nav>
            <nav aria-label={`${activeSettingsGroup?.label ?? "Settings"} pages`} className="flex flex-wrap gap-2">
              {activeSettingsGroup?.items.filter((item) => visibleNav.some((navItem) => navItem.key === item)).map((key) => <button key={key} type="button" aria-current={section === key ? "page" : undefined} onClick={() => navigateTo(destinationSection(key))} className={`min-h-11 rounded-xl border px-3 text-sm font-medium ${section === key ? "border-primary bg-primary/10 text-primary" : "border-gray-200 text-gray-600 dark:text-slate-300"}`}>{title(destinationSection(key))}</button>)}
            </nav>
          </div>}
          {section === "overview" && <AdminOverview token={token} config={config} trackingRevision={trackingRevision} onPendingReviewsChange={setPendingReviewCount} onNavigate={navigateTo} onOpenOrder={(id) => { setOpenOrderId(id); navigateTo("orders"); }} />}
          {section === "products" && <AdminProducts token={token} adminTheme={adminTheme} addSignal={addProductSignal} />}
          {section === "media" && <MediaLibrary token={token} />}
          {section === "categories" && <AdminCategories token={token} config={config} save={save} saving={saving} />}
          {section === "orders" && <AdminOrders token={token} config={config} isAdmin={staffScope?.role === "ADMIN"} canViewIncompleteCheckouts={canManageOrders} focusIncompleteCheckouts={location.view === "incomplete-checkouts"} initialOrderId={openOrderId} onInitialOrderOpened={() => setOpenOrderId(null)} language="en" />}
          {section === "reports" && <AdminOrderSourceReport token={token} />}
          {section === "coupons" && <AdminCoupons token={token} />}
          {section === "reviews" && <AdminReviews token={token} />}
          {section === "staff" && <AdminStaff token={token} />}
          {section === "activity" && staffScope?.role === "ADMIN" && <ActivityLogPage token={token} />}
          {section === "backups" && staffScope?.role === "ADMIN" && <BackupPanel />}
          {section === "home" && <HomeLayoutSettings config={config} save={save} saving={saving} token={token} />}
          {section === "banner" && <BannerSettings config={config} save={save} saving={saving} token={token} />}
          {section === "menu" && <MenuBuilder config={config} save={save} saving={saving} />}
          {section === "marketing" && <MarketingChatSettings config={config} save={save} saving={saving} onTrackingSaved={() => { setTrackingRevision((v) => v + 1); setSettingsDirty(false); }} onTrackingDirty={() => setSettingsDirty(true)} />}
          {section === "features" && <FeatureSettings config={config} save={save} saving={saving} />}
{section === "payments" && staffScope?.role === "ADMIN" && <PaymentSettings config={config} save={save} saving={saving} />}
        {section === "delivery" && <DeliverySettings config={config} save={save} saving={saving} token={token} isAdmin={staffScope?.role === "ADMIN"} mode="delivery" />}
        {section === "courier" && staffScope?.role === "ADMIN" && <DeliverySettings config={config} save={save} saving={saving} token={token} isAdmin mode="courier" />}
        {section === "email" && staffScope?.role === "ADMIN" && <DeliverySettings config={config} save={save} saving={saving} token={token} isAdmin mode="email" />}
        {section === "account" && <div className="max-w-3xl"><ChangePasswordCard /></div>}
          {section === "checkout" && <CheckoutFormSettings config={config} save={save} saving={saving} />}
          {section === "storage" && staffScope?.role === "ADMIN" && <StorageSettings save={save} saving={saving} configured={config.storageConfigured} storage={config.storageConfig} />}
        </div>
      </div>

      {/* MOBILE BOTTOM NAVIGATION */}
      <nav aria-label="Mobile admin navigation" className="fixed inset-x-0 bottom-0 z-40 border-t border-gray-200 bg-white/95 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] backdrop-blur dark:border-white/6 dark:bg-[#0d0d1a]/95 lg:hidden">
        <div className="grid grid-cols-5 gap-1.5">
          {[{ id: "home", label: "Home", Icon: FiHome }, { id: "orders", label: "Orders", Icon: FiShoppingCart }, { id: "add", label: "+ Add", Icon: FiPlus }, { id: "products", label: "Products", Icon: FiPackage }].map((tab) => {
            const group = visibleGroups.find((candidate) => candidate.id === tab.id);
            const targets = group?.subsections.flatMap((subsection) => subsection.items) ?? [];
            const firstTarget = targets[0];
            const reviews = targets.find((target) => target === "reviews");
            const target = tab.id === "add" ? (visibleNav.some((n) => n.key === "products") ? "products" : undefined) : tab.id === "orders" && !targets.includes("orders") ? reviews : firstTarget;
            const active = groupForSection(section) === tab.id;
            return <button key={tab.id} type="button" disabled={!target} onClick={() => { if (!target) return; if (tab.id === "add") setAddProductSignal((v) => v + 1); navigateTo(target); }} aria-current={active ? "page" : undefined} className={`flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[10px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${active ? "bg-primary/10 text-primary" : "text-gray-500 dark:text-slate-400"}`}>
              <tab.Icon size={18} aria-hidden="true" />
              <span className="leading-none">{tab.label}</span>
            </button>;
          })}
          <button type="button" aria-haspopup="dialog" aria-expanded={moreOpen} onClick={() => setMoreOpen(true)} className={`flex min-h-12 flex-col items-center justify-center gap-1 rounded-xl px-1 text-[10px] font-semibold ${moreOpen ? "bg-primary/10 text-primary" : "text-gray-500 dark:text-slate-400"}`}><FiMoreHorizontal size={18} aria-hidden="true" /><span className="leading-none">More</span></button>
        </div>
      </nav>

      {moreOpen && <div className="fixed inset-0 z-50 flex items-end bg-black/50 lg:hidden" onMouseDown={(event) => { if (event.target === event.currentTarget) setMoreOpen(false); }}>
        <section role="dialog" aria-modal="true" aria-labelledby="mobile-more-title" className="max-h-[85dvh] w-full overflow-y-auto rounded-t-3xl border-t border-gray-200 bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-2xl dark:border-white/10 dark:bg-[#11111a]">
          <div className="mb-3 flex items-center justify-between"><h2 id="mobile-more-title" className="text-lg font-bold">More</h2><button type="button" aria-label="Close More menu" onClick={() => setMoreOpen(false)} className="grid min-h-11 min-w-11 place-items-center rounded-xl hover:bg-gray-100 dark:hover:bg-white/8"><FiX /></button></div>
          {visibleGroups.filter((group) => group.id !== "home").map((group) => <div key={group.id} className="mb-2 rounded-xl border border-gray-100 p-2 dark:border-white/8">
            <p className="px-2 py-1 text-xs font-bold uppercase tracking-wide text-gray-400">{group.label}</p>
            {group.subsections.flatMap((subsection) => subsection.items).map((target) => <button key={target} type="button" onClick={() => navigateTo(target)} className="flex min-h-11 w-full items-center gap-3 rounded-lg px-3 text-left text-sm font-medium hover:bg-gray-100 dark:hover:bg-white/8"><span>{NAV.find((item) => item.key === target)?.icon}</span><span className="flex flex-1 items-center justify-between gap-2">{destinationLabel(target)}{target === "reviews" && pendingReviewCount > 0 && <span className="rounded-full bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold leading-none text-rose-700">{pendingReviewCount}</span>}</span></button>)}
          </div>)}
          <button type="button" onClick={signOut} className="mt-2 flex min-h-12 w-full items-center rounded-xl bg-rose-50 px-4 text-left text-sm font-bold text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">Sign out</button>
        </section>
      </div>}
    </div>
  );
}

/* ==================== OVERVIEW ==================== */
function SetupChecklist({ config, compact, trackingRevision }: { config: Config; compact: boolean; trackingRevision: number }) {
  const [pixels, setPixels] = useState({ meta: false, ga: false });
  useEffect(() => {
    let active = true;
    fetch("/api/admin/settings/tracking", { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then((s) => {
      if (active && s) setPixels({ meta: Boolean(s.metaPixelId), ga: Boolean(s.gaMeasurementId) });
    }).catch(() => { if (active) setPixels({ meta: false, ga: false }); });
    return () => { active = false; };
  }, [trackingRevision]);
  const couriers = config.courierConfig ?? {};
  const courierReady = Boolean((couriers.steadfast?.enabled && couriers.steadfast.apiKey && couriers.steadfast.secretKey) || (couriers.pathao?.enabled && couriers.pathao.apiToken) || (couriers.redx?.enabled && couriers.redx.apiKey) || (couriers.carrybee?.enabled && couriers.carrybee.clientId && couriers.carrybee.clientSecret && couriers.carrybee.clientContext));
  const paymentReady = config.featureFlags.cod || Boolean(config.paymentConfig?.bkash?.enabled || config.paymentConfig?.nagad?.enabled || config.paymentConfig?.sslcommerz?.enabled);
  const shippingReady = Boolean(config.shippingConfig?.options?.some((o) => o.name?.trim() && Number(o.charge) >= 0));
  const essentials = [["Payment method or COD", paymentReady], ["Shipping charges set", shippingReady], ["Courier enabled with keys", courierReady]] as const;
  const advanced = [["SMTP configured", config.emailConfigured], ["Checkout form saved", Boolean(config.checkoutForm && Object.keys(config.checkoutForm).length)], ["Storage configured", config.storageConfigured], ["Meta pixel set", pixels.meta], ["GA pixel set", pixels.ga]] as const;
  const advancedIncomplete = advanced.some(([, done]) => !done);
  const essentialsComplete = essentials.every(([, done]) => done);
  if (essentialsComplete && !advancedIncomplete) return null;
  if (essentialsComplete) return <details className="rounded-2xl border border-gray-100 bg-white p-3 dark:border-white/8 dark:bg-white/4 sm:p-4"><summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">Advanced setup</summary><div className="grid grid-cols-1 gap-1 pt-2 sm:grid-cols-2">{advanced.map(([label, done]) => <div key={label} className="flex min-h-9 items-center gap-2 text-xs"><span className={done ? "font-bold text-emerald-600" : "font-bold text-rose-600"}>{done ? "OK" : "!"}</span><span>{label}</span></div>)}</div></details>;
  return <section aria-label="Setup Checklist" className={`rounded-2xl border border-gray-100 bg-white dark:border-white/8 dark:bg-white/4 ${compact ? "p-3 sm:p-4" : "p-4"}`}>
    <h2 className="mb-2 text-sm font-bold">Setup Checklist</h2><div className="grid grid-cols-1 gap-1 sm:grid-cols-3">
      {essentials.map(([label, done]) => <div key={label} className="flex min-h-9 items-center gap-2 text-xs"><span aria-label={done ? "Configured" : "Needs setup"} className={done ? "font-bold text-emerald-600" : "font-bold text-rose-600"}>{done ? "OK" : "!"}</span><span>{label}</span></div>)}
    </div>{advancedIncomplete && <details className="mt-2 border-t border-gray-100 pt-2 dark:border-white/8"><summary className="min-h-11 cursor-pointer content-center text-xs font-semibold text-gray-600 dark:text-slate-300">Advanced setup</summary><div className="grid grid-cols-1 gap-1 sm:grid-cols-2">{advanced.map(([label, done]) => <div key={label} className="flex min-h-9 items-center gap-2 text-xs"><span className={done ? "font-bold text-emerald-600" : "font-bold text-rose-600"}>{done ? "OK" : "!"}</span><span>{label}</span></div>)}</div></details>}
  </section>;
}

function AdminOverview({ token, config, trackingRevision, onPendingReviewsChange, onNavigate, onOpenOrder }: { token: string; config: Config; trackingRevision: number; onPendingReviewsChange: (count: number) => void; onNavigate: (section: Section) => void; onOpenOrder: (orderId: string) => void }) {
  const [courierSectionOpen, setCourierSectionOpen] = useState(() => { try { return localStorage.getItem("epic-overview-couriers-open") !== "0"; } catch { return true; } });
  const [collapsedCouriers, setCollapsedCouriers] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem("epic-overview-courier-collapsed") || "{}") as Record<string, boolean>; } catch { return {}; } });
  const toggleCourierSection = () => setCourierSectionOpen((open) => { try { localStorage.setItem("epic-overview-couriers-open", open ? "0" : "1"); } catch { /* ignore */ } return !open; });
  const toggleCourierCard = (key: string) => setCollapsedCouriers((prev) => { const next = { ...prev, [key]: !prev[key] }; try { localStorage.setItem("epic-overview-courier-collapsed", JSON.stringify(next)); } catch { /* ignore */ } return next; });
  const [data, setData] = useState<{ products: number; recentOrders: Order[]; customers: number; pendingReviews: number; lowStock: { id: string; name: string; stock: number }[]; statusCounts: Record<string, number>; payment: Record<string, { count: number; amount: number }>; totalOrders: number; allTimeStatusCounts: Record<string, { count: number; amount: number }>; pendingRevenue: { count: number; amount: number }; selectedStatusAmounts: Record<string, number>; selectedDateTotal: { count: number; amount: number; average: number }; totalOrderAmount: number; averageOrderValue: number; today: { count: number; gross: number }; yesterday: { count: number; gross: number; amount?: number }; pending: { count: number; amount: number }; codOutstanding: { count: number; amount: number }; selectedDate: string; selectedOrders: Order[]; priorDayOrders: Order[]; priorDayAmount: number; selectedCheckouts: { sessionId: string; name?: string | null; phone?: string | null; email?: string | null; address?: string | null; items: { name: string; qty: number; price: number }[]; total: string; updatedAt: string }[]; selectedStatusCounts: Record<string, number | { count: number; amount: number }>; yesterdayNonCancelled: number; paidOrders: { count: number; amount: number }; allCancelled?: { count: number; amount: number }; incompleteCheckout?: { count: number; amount: number }; todayTodo?: Record<string, { count: number; amount: number }>; alerts: { oldPending: Order[]; deliveredUnpaid: Order[]; confirmedUnsent: Order[] }; courierStats?: { key: string; name: string; total: number; pending: number; delivered: number; partialDelivered: number; holdReview: number; cancelledReturned: number; other: number; paid: number; totalAmount: number; pendingAmount: number; deliveredAmount: number; paidAmount: number }[]; salesTrend: { day: string; paid: number; gross: number }[]; hotProducts: [string, number][]; repeatCustomers: { name: string; count: number }[] } | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [insightsData, setInsightsData] = useState<{ hotProducts: [string, number][]; repeatCustomers: { name: string; count: number }[] } | null>(null);
  const [dashboardError, setDashboardError] = useState(false);
  const [selectedDate, setSelectedDate] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }));
  const [overviewPreset, setOverviewPreset] = useState("today");
  const [activeMetric, setActiveMetric] = useState<string | null>(null);
  const [listReload, setListReload] = useState(0);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cardTriggerRef = useRef<HTMLElement | null>(null);
  const [listRange, setListRange] = useState("all");
  const [listFrom, setListFrom] = useState("");
  const [listTo, setListTo] = useState("");
  const [listData, setListData] = useState<{ count: number; amount: number; items: Order[]; products?: { id: string; name: string; sku: string | null; price: number | string; stock: number; isActive: boolean }[]; checkouts?: { sessionId: string; name?: string | null; phone?: string | null; email?: string | null; address?: string | null; items: { name: string; qty: number }[]; total: string; updatedAt: string }[] } | null>(null);
  const [salesMode, setSalesMode] = useState<"paid" | "gross">("paid");
  const [sfBalance, setSfBalance] = useState<number | null>(null);
  const [sfBalanceVisible, setSfBalanceVisible] = useState(false);
  const [syncingSteadfast, setSyncingSteadfast] = useState(false);

  const load = () => {
    setDashboardLoading(true); setDashboardError(false);
    api(`/api/admin/dashboard?date=${selectedDate}&preset=${overviewPreset}`, token)
      .then((r) => { if (!r.ok) throw new Error("Could not load dashboard"); return r.json(); })
      .then((result) => { setData(result); onPendingReviewsChange(result.pendingReviews ?? 0); })
      .catch(() => setDashboardError(true))
      .finally(() => setDashboardLoading(false));
  };

  useEffect(() => {
    load();
  }, [token, selectedDate, overviewPreset, onPendingReviewsChange]);

  useEffect(() => {
    if (!activeMetric) { setListData(null); return; }
    let currentRequest = true;
    setListData(null);
    let from = listRange === "custom" ? listFrom : "", to = listRange === "custom" ? listTo : "";
    if (listRange === "today") from = to = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
    if (listRange === "yesterday") { const d = new Date(Date.now() - 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }); from = to = d; }
    if (listRange === "7days") { const now = new Date(); to = now.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }); const d = new Date(now.getTime() - 6 * 86400000); from = d.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }); }
    if (listRange === "month") { to = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" }); from = `${to.slice(0, 7)}-01`; }
    const params = new URLSearchParams({ metric: activeMetric }); if (from) params.set("from", from); if (to) params.set("to", to);
    setListLoading(true); setListError(null);
    api(`/api/admin/dashboard/list?${params}`, token).then(async r => { const result = await r.json(); if (!r.ok) throw new Error(result.error || "Could not load orders"); if (currentRequest) setListData(result); }).catch((error) => { if (currentRequest) setListError(error instanceof Error ? error.message : "Could not load orders"); }).finally(() => { if (currentRequest) setListLoading(false); });
    return () => { currentRequest = false; };
  }, [activeMetric, listRange, listFrom, listTo, token, listReload]);

  useEffect(() => {
    if (!activeMetric) return;
    const priorOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => dialogRef.current?.querySelector<HTMLElement>("button, select, input, a")?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setActiveMetric(null); return; }
      if (event.key !== "Tab" || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), select:not([disabled]), input:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')];
      if (!focusable.length) return;
      const first = focusable[0], last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => { window.clearTimeout(focusTimer); document.removeEventListener("keydown", onKeyDown); document.body.style.overflow = priorOverflow; cardTriggerRef.current?.focus(); };
  }, [activeMetric]);

  async function updateOrderStatus(id: string, status: string, paymentStatus: string) {
    try {
      if (status === "CANCELLED" && !window.confirm("Cancel this order? This changes its order status.")) return;
      if (paymentStatus === "PAID" && !window.confirm("Mark this order as paid? This changes payment records.")) return;
      let followUpAt: string | null | undefined;
      if (status === "HOLD") { const entered = window.prompt("Optional follow-up date (YYYY-MM-DD); leave blank to skip", ""); if (entered === null) return; if (entered && !/^\d{4}-\d{2}-\d{2}$/.test(entered)) { toast.error("Enter a date as YYYY-MM-DD"); return; } followUpAt = entered || null; }
      const res = await api(`/api/admin/orders/${id}`, token, { method: "PATCH", body: JSON.stringify({ status, paymentStatus, ...(status === "HOLD" ? { followUpAt } : {}) }) });
      if (res.ok) {
        const updated = await res.json();
        const prior = [...(data?.selectedOrders ?? []), ...(data?.recentOrders ?? [])].find((order) => order.id === id);
        const snapshot = updated.undoSnapshot; if (snapshot && (snapshot.status !== status || snapshot.paymentStatus !== paymentStatus)) toast.custom((t) => <div className="flex items-center gap-3 rounded-xl bg-gray-900 px-4 py-3 text-sm text-white shadow-lg"><span>Order updated</span><button type="button" className="font-bold text-emerald-300 underline" onClick={async () => { toast.dismiss(t.id); const undo = await api(`/api/admin/orders/${id}/undo`, token, { method: "POST", body: JSON.stringify({ expectedStatus: status, expectedPaymentStatus: paymentStatus, expectedUpdatedAt: updated.updatedAt, restoreStatus: snapshot.status, restorePaymentStatus: snapshot.paymentStatus, restoreFollowUpAt: snapshot.followUpAt ?? null, restoreCourierName: snapshot.courierName ?? null, restoreCourierTrackingId: snapshot.courierTrackingId ?? null }) }); if (undo.ok) { toast.success("Order change undone"); load(); setListReload((value) => value + 1); } else toast.error("Could not undo; order may have changed"); }}>Undo</button></div>, { duration: 5000 });
        toast.success("Order status updated");
        load();
        setListReload((value) => value + 1);
      }
    } catch {
      toast.error("Order update failed");
    }
  }

  async function loadSfBalance() {
    try {
      const response = await api("/api/admin/steadfast/balance", token);
      const result = await response.json();
      if (response.ok) setSfBalance(Number(result.balance));
      else toast.error(result.error || "Steadfast balance load failed");
    } catch { toast.error("Steadfast balance load failed"); }
  }

  async function syncSteadfastFromOverview() {
    setSyncingSteadfast(true);
    try {
      let cursor = "", synced = 0, failed = 0;
      do {
        const response = await api(`/api/admin/orders/sync-all-steadfast${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, token, { method: "POST" });
        const result = await response.json();
        if (!response.ok) { toast.error(result.error || "Steadfast sync failed"); return; }
        synced += Number(result.synced ?? 0); failed += Number(result.failed ?? 0); cursor = result.nextCursor ?? "";
        if (!result.hasMore) break;
      } while (cursor);
      toast.success(`Synced ${synced} parcels${failed ? `, ${failed} failed` : ""}`);
      load();
    } catch { toast.error("Steadfast sync failed"); }
    finally { setSyncingSteadfast(false); }
  }

  const orders = (data?.selectedOrders ?? []).slice(0, 5);
  const alertOrders = [...(data?.alerts.confirmedUnsent ?? [])];
  const pendingOverdue = data?.todayTodo?.oldPending?.count ?? data?.alerts.oldPending?.length ?? 0;
  const lowStock = data?.lowStock ?? [];
  const daily = data?.salesTrend.map((row) => ({ label: new Date(row.day).toLocaleDateString(undefined, { month: "short", day: "numeric" }), value: salesMode === "paid" ? row.paid : row.gross })) ?? [];
  const maxDaily = Math.max(1, ...daily.map((d) => d.value));
  type SummaryCard = { key: string; label: string; count: number; amount: number | null; icon: ReactNode; tone: string; urgency?: boolean };
  const dailyCards: SummaryCard[] = [
    { key: "SELECTED_TOTAL", label: "Today's Orders", count: data?.today.count ?? 0, amount: data?.today.gross ?? 0, icon: <FiShoppingCart size={20} />, tone: "text-blue-700 bg-blue-100" },
    { key: "YESTERDAY", label: "Yesterday's Orders", count: data?.yesterday.count ?? 0, amount: data?.yesterday.gross ?? 0, icon: <FiShoppingCart size={20} />, tone: "text-indigo-700 bg-indigo-100" },
  ];
  const at = (k: string) => data?.allTimeStatusCounts?.[k] ?? { count: 0, amount: 0 };
  const allTimeCards: SummaryCard[] = [
    { key: "TOTAL", label: "Total Orders", count: data?.totalOrders ?? 0, amount: data?.totalOrderAmount ?? 0, icon: <FiLayers size={20} />, tone: "text-blue-800 bg-blue-100" },
    { key: "PENDING", label: "Pending", count: at("PENDING").count, amount: at("PENDING").amount, icon: <FiClock size={20} />, tone: "text-amber-700 bg-amber-100" },
    { key: "CONFIRMED", label: "Confirmed", count: at("CONFIRMED").count, amount: at("CONFIRMED").amount, icon: <FiCheck size={20} />, tone: "text-orange-700 bg-orange-100" },
    { key: "HOLD", label: "Hold", count: at("HOLD").count, amount: at("HOLD").amount, icon: <FiPauseCircle size={20} />, tone: "text-rose-700 bg-rose-100" },
    { key: "IN_COURIER", label: "In Courier", count: at("IN_COURIER").count + at("SHIPPED").count, amount: at("IN_COURIER").amount + at("SHIPPED").amount, icon: <FiTruck size={20} />, tone: "text-sky-700 bg-sky-100" },
    { key: "DELIVERED", label: "Delivered", count: at("DELIVERED").count, amount: at("DELIVERED").amount, icon: <FiCheck size={20} />, tone: "text-emerald-700 bg-emerald-100" },
    { key: "RETURNED", label: "Returned", count: at("RETURNED").count, amount: at("RETURNED").amount, icon: <FiX size={20} />, tone: "text-rose-700 bg-rose-100" },
    { key: "ALL_CANCELLED", label: "Cancelled", count: data?.allCancelled?.count ?? at("CANCELLED").count, amount: data?.allCancelled?.amount ?? at("CANCELLED").amount, icon: <FiX size={20} />, tone: "text-rose-700 bg-rose-100" },
    { key: "INCOMPLETE", label: "Incomplete", count: data?.incompleteCheckout?.count ?? 0, amount: data?.incompleteCheckout?.amount ?? 0, icon: <FiPhone size={20} />, tone: "text-rose-700 bg-rose-100" },
    { key: "PAID", label: "Paid", count: data?.paidOrders.count ?? 0, amount: data?.paidOrders.amount ?? 0, icon: <FiDollarSign size={20} />, tone: "text-emerald-700 bg-emerald-100" },
    { key: "COD", label: "COD Outstanding", count: data?.codOutstanding.count ?? 0, amount: data?.codOutstanding.amount ?? 0, icon: <FiDollarSign size={20} />, tone: "text-amber-700 bg-amber-100" },
    { key: "PRODUCTS", label: "Products", count: data?.products ?? 0, amount: null, icon: <FiBox size={20} />, tone: "text-primary bg-primary/10" },
  ];
  const dashboardCards = [...dailyCards, ...allTimeCards];
  const enabledCouriers = [
    { key: "steadfast", name: "Steadfast", enabled: Boolean(config.courierConfig?.steadfast?.enabled) },
    { key: "pathao", name: "Pathao", enabled: Boolean(config.courierConfig?.pathao?.enabled) },
    { key: "redx", name: "RedX", enabled: Boolean(config.courierConfig?.redx?.enabled) },
    { key: "carrybee", name: "CarryBee", enabled: Boolean(config.courierConfig?.carrybee?.enabled) },
  ].filter((courier) => courier.enabled);
  const courierStatByKey = new Map((data?.courierStats ?? []).map((stat) => [stat.key, stat]));
  const overviewCouriers = [
    ...enabledCouriers.map((courier) => courierStatByKey.get(courier.key) ?? { key: courier.key, name: courier.name, total: 0, pending: 0, delivered: 0, partialDelivered: 0, holdReview: 0, cancelledReturned: 0, other: 0, paid: 0, totalAmount: 0, pendingAmount: 0, deliveredAmount: 0, paidAmount: 0 }),
    ...(data?.courierStats ?? []).filter((stat) => !enabledCouriers.some((courier) => courier.key === stat.key)),
  ];
  const activeCard = dashboardCards.find((card) => card.key === activeMetric);
  const metricOrders = listData?.items ?? [];
  const openSummaryList = (card: SummaryCard, trigger: HTMLButtonElement) => {
    cardTriggerRef.current = trigger;
    setActiveMetric(card.key);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" });
    const allTime = ["PENDING", "CONFIRMED", "HOLD", "IN_COURIER", "DELIVERED", "RETURNED", "TOTAL", "PAID", "COD", "ALL_CANCELLED", "PRODUCTS", "INCOMPLETE"].includes(card.key);
    const rangePreset = allTime ? "all" : card.key === "YESTERDAY" ? "yesterday" : "custom";
    setListRange(rangePreset);
    setListFrom(card.key === "YESTERDAY" ? "" : today);
    setListTo(card.key === "YESTERDAY" ? "" : today);
  };
  const renderSummaryCards = (cards: SummaryCard[], section: "daily" | "lifetime") => dashboardLoading && !data
    ? <div aria-label={`Loading ${section === "daily" ? "Today's Work" : "All-Time Stats"}`} className={`grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 ${section === "daily" ? "[&>*:first-child]:col-span-2 sm:[&>*:first-child]:col-span-1" : ""}`}>{Array.from({ length: cards.length }, (_, index) => <div key={index} className={`${section === "daily" && index === 0 ? "col-span-2 sm:col-span-1" : section === "daily" && index === cards.length - 1 ? "lg:col-span-2" : ""} min-h-[104px] animate-pulse rounded-2xl bg-slate-100 dark:bg-white/8`} />)}</div>
    : <div className={`grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 ${section === "daily" ? "[&>*:first-child]:col-span-2 sm:[&>*:first-child]:col-span-1" : ""}`}>{cards.map((card) => <button key={card.key} type="button" onClick={(event) => openSummaryList(card, event.currentTarget)} className={`flex min-h-[104px] min-w-0 flex-col justify-between rounded-2xl border p-3 text-left shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:min-h-[112px] sm:p-4 ${section === "daily" && card.key === "YESTERDAY" ? "lg:col-span-2" : ""} ${card.urgency && card.count > 0 ? "border-orange-200 bg-orange-50 dark:border-orange-400/30 dark:bg-orange-400/10" : "border-gray-100 bg-white dark:border-white/8 dark:bg-[#151522]"}`}>
      <span className="flex w-full min-w-0 items-start justify-between gap-1.5"><span className="flex min-w-0 flex-1 flex-col items-start gap-1"><span className="line-clamp-2 break-words text-[13px] font-semibold leading-4 text-slate-700 dark:text-slate-200"><span className="sm:hidden">{card.key === "ALL_CANCELLED" ? "Cancelled" : card.label}</span><span className="hidden sm:inline">{card.label}</span></span>{card.key === "PENDING" && pendingOverdue > 0 && <span className="inline-flex max-w-full whitespace-nowrap rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold leading-3 text-amber-800">{pendingOverdue} over 2 days</span>}</span><FiChevronRight className="mt-1 hidden shrink-0 text-slate-400 sm:block" size={14} /><span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${card.urgency && card.count > 0 ? "bg-orange-100 text-orange-700 dark:bg-orange-400/15 dark:text-orange-200" : card.tone}`}>{card.icon}</span></span>
      <span className="mt-2 flex items-end justify-between gap-2"><strong className="text-2xl font-bold leading-none tracking-tight text-slate-950 dark:text-white sm:text-3xl">{card.count.toLocaleString()}</strong>{card.amount !== null && <span className="truncate text-sm font-bold text-slate-700 dark:text-slate-200">{money(card.amount)}</span>}</span>
    </button>)}</div>;


  return (
    <div className="flex flex-col gap-6 pb-24 lg:pb-0">
      <div className="order-1 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-bold text-gray-900 dark:text-white">Store overview</h2><p className="text-xs text-gray-400">Live store performance and action items</p></div><div className="flex w-full gap-2 sm:w-auto"><Button className="min-h-11 flex-1 font-semibold shadow-sm sm:flex-none" size="sm" color="primary" variant="solid" onPress={()=>onNavigate("products")}>Add Product</Button><Button className="min-h-11 flex-1 sm:flex-none" size="sm" variant="flat" onPress={syncSteadfastFromOverview} isLoading={syncingSteadfast}><FiRefreshCw className={syncingSteadfast ? "animate-spin" : ""} /> Sync Steadfast</Button></div></div>
      {dashboardError && <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10"><span>Could not refresh dashboard data.</span><Button size="sm" className="min-h-11" onPress={load}>Retry</Button></div>}
      <section aria-labelledby="todays-work-heading" className="order-1 space-y-3">
        <div><h3 id="todays-work-heading" className="text-lg font-bold text-gray-900 dark:text-white">Today&apos;s Work</h3><p className="text-sm text-slate-500 dark:text-slate-400">Orders that need attention and recent daily activity.</p></div>
        {renderSummaryCards(dailyCards, "daily")}
      </section>
      <section aria-labelledby="all-time-stats-heading" className="order-2 space-y-3">
        <div><h3 id="all-time-stats-heading" className="text-lg font-bold text-gray-900 dark:text-white">All-Time Stats</h3><p className="text-sm text-slate-500 dark:text-slate-400">Lifetime order, payment, and product totals.</p></div>
        {renderSummaryCards(allTimeCards, "lifetime")}
      </section>
      <section aria-labelledby="courier-stats-heading" className="order-2 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div><h3 id="courier-stats-heading" className="text-lg font-bold text-gray-900 dark:text-white">Courier Parcels</h3><p className="text-sm text-slate-500 dark:text-slate-400">Parcel status for each courier you have added.</p></div>
          <button type="button" onClick={toggleCourierSection} aria-expanded={courierSectionOpen} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-gray-200 px-3 text-sm font-semibold text-gray-700 transition hover:bg-gray-50 dark:border-white/10 dark:text-slate-200 dark:hover:bg-white/5">
            {courierSectionOpen ? "Hide" : `Show (${overviewCouriers.length})`}
            <FiChevronDown size={16} className={`transition-transform duration-300 ${courierSectionOpen ? "rotate-180" : ""}`} />
          </button>
        </div>
        {!courierSectionOpen ? null : dashboardLoading && !data ? (
          <div aria-label="Loading Courier Parcels" className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3"><div className="min-h-[220px] animate-pulse rounded-2xl bg-slate-100 dark:bg-white/8" /></div>
        ) : overviewCouriers.length ? (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {overviewCouriers.map((courier) => (
              <article key={courier.key} className="min-w-0 self-start rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-white/8 dark:bg-[#151522]">
                <button type="button" onClick={() => toggleCourierCard(courier.key)} aria-expanded={!collapsedCouriers[courier.key]} className="flex min-h-11 w-full min-w-0 items-center justify-between gap-3 text-left">
                  <span className="flex min-w-0 items-center gap-2.5">
                    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-indigo-500/10 text-indigo-600 dark:text-indigo-300"><FiTruck size={17} aria-hidden="true" /></span>
                    <span className="min-w-0"><span className="block truncate font-bold text-gray-900 dark:text-white">{courier.name}</span><span className="block text-xs text-slate-500 dark:text-slate-400">{courier.total.toLocaleString()} parcels sent{collapsedCouriers[courier.key] ? ` · ${courier.pending.toLocaleString()} pending · ${courier.delivered.toLocaleString()} clear` : ""}</span></span>
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    <span className="text-right"><span className="block font-bold text-gray-900 dark:text-white">{money(courier.totalAmount)}</span><span className="block text-[11px] text-slate-500 dark:text-slate-400">total value</span></span>
                    <FiChevronDown size={16} className={`text-slate-400 transition-transform duration-300 ${collapsedCouriers[courier.key] ? "" : "rotate-180"}`} />
                  </span>
                </button>
                {!collapsedCouriers[courier.key] && <>
                <div className="mt-4 grid grid-cols-3 gap-2">
                  {[
                    { label: "Pending", value: courier.pending, amount: courier.pendingAmount, tone: "text-sky-700 dark:text-sky-300" },
                    { label: "Delivered / Clear", value: courier.delivered, amount: courier.deliveredAmount, tone: "text-emerald-700 dark:text-emerald-300" },
                    { label: "Paid", value: courier.paid, amount: courier.paidAmount, tone: "text-emerald-700 dark:text-emerald-300" },
                    { label: "Hold / Review", value: courier.holdReview, amount: null, tone: "text-amber-700 dark:text-amber-300" },
                    { label: "Partial", value: courier.partialDelivered, amount: null, tone: "text-teal-700 dark:text-teal-300" },
                    { label: "Cancelled / Returned", value: courier.cancelledReturned, amount: null, tone: "text-rose-700 dark:text-rose-300" },
                  ].map((stat) => (
                    <div key={stat.label} className="min-w-0 rounded-xl bg-slate-50 p-2.5 dark:bg-white/5">
                      <p className="text-[11px] font-semibold leading-tight text-slate-500 dark:text-slate-400">{stat.label}</p>
                      <p className={`mt-1 text-xl font-bold leading-none ${stat.tone}`}>{stat.value.toLocaleString()}</p>
                      {stat.amount !== null && <p className="mt-1 truncate text-[11px] text-slate-500 dark:text-slate-400">{money(stat.amount)}</p>}
                    </div>
                  ))}
                </div>
                {courier.other > 0 && <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">Other / not synced: <b className="text-gray-700 dark:text-slate-200">{courier.other.toLocaleString()}</b></p>}
                {courier.total === 0 && <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">No parcels sent with this courier yet.</p>}
                </>}
              </article>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-white/8 dark:bg-[#151522]">
            <p className="text-sm text-slate-600 dark:text-slate-300">No courier added yet. Add a courier and its parcel totals will show here.</p>
            <Button size="sm" className="min-h-11" color="primary" onPress={() => onNavigate("delivery")}>Add courier</Button>
          </div>
        )}
      </section>
      <section aria-labelledby="date-range-heading" className="order-2 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-white/8 dark:bg-[#151522]">
        <div className="min-w-0"><h3 id="date-range-heading" className="font-bold text-gray-900 dark:text-white">Date filter</h3><p className="text-sm text-slate-600 dark:text-slate-300">Filters Recent Orders and Sales trend. Orders in range: {data?.selectedDateTotal.count ?? 0} | {money(data?.selectedDateTotal.amount ?? 0)}</p></div>
        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:items-center">
          <label className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">Date <input type="date" value={selectedDate} onChange={(event) => { setSelectedDate(event.target.value); setOverviewPreset("date"); setActiveMetric(null); }} className="min-h-11 rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-gray-800 shadow-sm dark:border-white/10 dark:bg-[#151522] dark:text-white" /></label>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto sm:flex-wrap">{([ ["Today", 0], ["Yesterday", 1], ["Last 7 days", 7], ["This month", 30] ] as const).map(([label, days]) => <Button key={label} size="sm" className="min-h-11 w-full sm:w-auto" variant="flat" onPress={() => { const now = new Date(); if (days === 30) { now.setDate(1); setOverviewPreset("month"); } else if (days === 1) { now.setDate(now.getDate() - 1); setOverviewPreset("yesterday"); } else if (days === 7) { now.setDate(now.getDate() - 6); setOverviewPreset("7days"); } else setOverviewPreset("today"); setSelectedDate(now.toLocaleDateString("en-CA", { timeZone: "Asia/Dhaka" })); setActiveMetric(null); }}>{label}</Button>)}</div>
        </div>
      </section>
        {activeMetric && activeCard && <div className="fixed inset-0 z-[100] flex items-end bg-black/55 sm:items-center sm:justify-center sm:p-4" onMouseDown={(event) => { if (event.target === event.currentTarget) setActiveMetric(null); }}><div ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="overview-list-title" className="flex h-[96dvh] max-h-[96dvh] w-full max-w-[900px] flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl dark:bg-[#11111a] sm:h-[85vh] sm:max-h-[85vh] sm:rounded-2xl"><div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 px-4 py-3 dark:border-white/8"><div className="min-w-0"><h4 id="overview-list-title" className="text-base font-bold text-gray-900 dark:text-white">{activeCard.label}</h4><p className="text-xs text-slate-600 dark:text-slate-400">{listRange === "all" ? "All dates" : listRange === "custom" ? `${listFrom || "Any date"} — ${listTo || "Any date"}` : listRange === "today" ? "Today" : listRange === "yesterday" ? "Yesterday" : "Last 7 days"}</p></div><button type="button" aria-label="Close order list" onClick={() => setActiveMetric(null)} className="grid min-h-11 min-w-11 place-items-center rounded-lg text-gray-600 hover:bg-gray-100 dark:text-white dark:hover:bg-white/10"><FiX size={20} /></button><div className="flex w-full min-w-0 flex-wrap items-center gap-2"><select aria-label="List date preset" value={listRange} onChange={e=>setListRange(e.target.value)} className="min-h-11 max-w-full rounded-lg border px-3 text-sm"><option value="all">All dates</option><option value="today">Today</option><option value="yesterday">Yesterday</option><option value="7days">Last 7 days</option><option value="custom">Custom From-To</option></select>{listRange === "custom" && <><input aria-label="From date" type="date" value={listFrom} onChange={e=>setListFrom(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-lg border px-2 text-sm"/><input aria-label="To date" type="date" value={listTo} onChange={e=>setListTo(e.target.value)} className="min-h-11 min-w-0 flex-1 rounded-lg border px-2 text-sm"/></>}<span className="text-sm font-semibold text-gray-700 dark:text-gray-200">{listLoading ? "Loading..." : `${listData?.count ?? 0} ${activeMetric === "PRODUCTS" ? "products" : (activeMetric === "INCOMPLETE" || activeMetric === "TODO_INCOMPLETE") ? "checkouts" : "orders"} • ${money(listData?.amount ?? 0)}`}</span></div></div><div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {listLoading ? <div className="grid min-h-48 place-items-center text-sm text-gray-500">Loading orders...</div> : listError ? <div role="alert" className="grid min-h-48 place-items-center text-sm text-rose-600">{listError}</div> : (activeMetric === "INCOMPLETE" || activeMetric === "TODO_INCOMPLETE") ? listData?.checkouts?.length ? <div className="divide-y divide-gray-100 dark:divide-white/6">{listData.checkouts.map((checkout) => { const wa = bdWa(checkout.phone); return <div key={checkout.sessionId} className="grid gap-2 px-4 py-4 text-sm sm:grid-cols-4"><div><p className="font-semibold">{checkout.name || "Guest"}</p><p className="text-xs text-gray-500">{checkout.phone || checkout.email || "No contact details"}</p><div className="mt-2 flex gap-2">{checkout.phone && <a className="inline-flex min-h-11 items-center rounded-lg bg-primary px-3 text-white" href={`tel:${checkout.phone}`}>Call</a>}{wa && <a className="inline-flex min-h-11 items-center rounded-lg bg-emerald-600 px-3 text-white" target="_blank" rel="noreferrer" href={`https://wa.me/${wa}`}>WhatsApp</a>}</div></div><p className="text-gray-500">{checkout.address || "No address provided"}</p><p className="text-gray-500">{(checkout.items || []).map(item => item.name + " x " + item.qty).join(", ")}</p><p className="font-bold">{money(Number(checkout.total))}</p></div>; })}</div> : <p className="grid min-h-48 place-items-center text-sm text-gray-500">No matching checkouts</p> : activeMetric === "PRODUCTS" ? listData?.products?.length ? <div className="divide-y divide-gray-100 dark:divide-white/6">{listData.products.map(product => <div key={product.id} className="flex min-h-16 items-center justify-between gap-3 px-4 py-3"><div className="min-w-0"><p className="truncate font-semibold">{product.name}</p><p className="text-xs text-gray-500">{product.sku || "No SKU"} - {product.isActive ? "Active" : "Inactive"} - Stock {product.stock}</p></div><b className="shrink-0">{money(product.price)}</b></div>)}</div> : <p className="grid min-h-48 place-items-center text-sm text-gray-500">No products in the catalog.</p> : metricOrders.length ? <><div className="divide-y divide-gray-100 dark:divide-white/6 md:hidden">{metricOrders.map(order => <article key={order.id} className="space-y-3 px-4 py-4"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="font-mono font-bold text-primary">#{order.id.slice(0, 8)}</p><p className="truncate font-semibold">{order.shippingDetails?.name || "Guest"}</p><a className="block min-h-11 content-center text-sm text-primary" href={"tel:" + (order.shippingDetails?.phone || "")}>{order.shippingDetails?.phone || "No phone"}</a></div><div className="shrink-0 text-right"><p className="font-bold">{money(order.totalAmount)}</p><p className="text-xs">{order.paymentStatus}</p></div></div><p className="text-xs text-gray-500">{new Date(order.createdAt).toLocaleString()}</p><Select aria-label={"Change status for order " + order.id.slice(0, 8)} size="sm" selectedKeys={[order.status]} onChange={e => updateOrderStatus(order.id, e.target.value, order.paymentStatus)} className="min-h-11 w-full">{["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "DELIVERED", "CANCELLED"].map(status => <SelectItem key={status}>{STATUS_LABEL[status] || status}</SelectItem>)}</Select><div className="grid grid-cols-2 gap-2"><Button size="sm" className="min-h-11" isDisabled={order.paymentStatus === "PAID"} onPress={() => updateOrderStatus(order.id, order.status, "PAID")}>{order.paymentStatus === "PAID" ? "Paid" : "Mark Paid"}</Button><Button size="sm" variant="light" className="min-h-11" onPress={() => { setActiveMetric(null); onOpenOrder(order.id); }}>Open order</Button></div></article>)}</div><div className="hidden overflow-auto md:block"><table className="w-full min-w-[850px] text-left text-sm"><thead className="sticky top-0 bg-gray-50 text-[10px] uppercase text-gray-500 dark:bg-[#191923]"><tr>{["Order", "Customer", "Date", "Total", "Payment", "Status", "Actions"].map(h => <th key={h} className="px-3 py-3">{h}</th>)}</tr></thead><tbody className="divide-y divide-gray-100 dark:divide-white/6">{metricOrders.map(order => <tr key={order.id}><td className="px-3 py-3 font-mono font-bold text-primary">#{order.id.slice(0, 8)}</td><td className="px-3 py-3"><b className="block">{order.shippingDetails?.name || "Guest"}</b><span className="text-xs text-gray-500">{order.shippingDetails?.phone}</span></td><td className="whitespace-nowrap px-3 py-3 text-xs text-gray-500">{new Date(order.createdAt).toLocaleString()}</td><td className="px-3 py-3 font-bold">{money(order.totalAmount)}</td><td className="px-3 py-3">{order.paymentStatus}</td><td className="px-3 py-3"><Select aria-label={"Change status for order " + order.id.slice(0, 8)} size="sm" selectedKeys={[order.status]} onChange={e => updateOrderStatus(order.id, e.target.value, order.paymentStatus)} className="min-w-36">{["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "DELIVERED", "CANCELLED"].map(status => <SelectItem key={status}>{STATUS_LABEL[status] || status}</SelectItem>)}</Select></td><td className="px-3 py-3"><div className="flex items-center gap-2"><Button size="sm" className="min-h-11" isDisabled={order.paymentStatus === "PAID"} onPress={() => updateOrderStatus(order.id, order.status, "PAID")}>{order.paymentStatus === "PAID" ? "Paid" : "Mark Paid"}</Button><Button size="sm" variant="light" className="min-h-11" onPress={() => { setActiveMetric(null); onOpenOrder(order.id); }}>Open order</Button></div></td></tr>)}</tbody></table></div></> : <p className="grid min-h-48 place-items-center text-sm text-gray-500">No matching orders</p>}
        </div></div></div>}
      <div className="order-4 grid grid-cols-1 gap-3 sm:grid-cols-2"><div className="rounded-2xl border border-gray-100 dark:border-white/6 bg-white dark:bg-white/4 p-4"><p className="text-xs text-gray-400">Delivered COD outstanding</p><p className="mt-1 text-xl font-bold">{money(data?.codOutstanding.amount ?? 0)}</p><p className="text-[11px] text-gray-400">{data?.codOutstanding.count ?? 0} delivered unpaid orders</p></div><div className="rounded-2xl border border-gray-100 dark:border-white/6 bg-white dark:bg-white/4 p-4 flex items-center justify-between"><div><p className="text-xs text-gray-400">Steadfast balance</p><p className="mt-1 text-xl font-bold">{sfBalance === null ? "—" : sfBalanceVisible ? money(sfBalance) : "••••••"}</p></div><div className="flex items-center gap-1"><Button size="sm" variant="flat" onPress={loadSfBalance}>Refresh</Button><Button isIconOnly size="sm" variant="light" aria-label={sfBalanceVisible ? "Hide Steadfast balance" : "Show Steadfast balance"} title={sfBalanceVisible ? "Hide balance" : "Show balance"} onPress={()=>setSfBalanceVisible((visible)=>!visible)} className="min-w-9 text-gray-600 dark:text-slate-300"><span className="flex items-center justify-center">{sfBalanceVisible ? <FiEyeOff size={16} strokeWidth={2.5} /> : <FiEye size={16} strokeWidth={2.5} />}</span></Button></div></div></div>
      <div className="order-5 grid w-full grid-cols-1 gap-4">
        <div className="w-full min-w-0 rounded-2xl border border-gray-100 dark:border-white/6 bg-white dark:bg-white/4 p-5"><div className="flex flex-wrap justify-between items-center gap-2 mb-4"><h3 className="font-bold text-gray-900 dark:text-white">{salesMode === "paid" ? "Paid sales trend" : "All orders (Gross)"}</h3><div className="flex flex-wrap gap-1"><Button size="sm" className="min-h-11" variant={salesMode === "paid" ? "flat" : "light"} onPress={() => setSalesMode("paid")}>Paid</Button><Button size="sm" className="min-h-11" variant={salesMode === "gross" ? "flat" : "light"} onPress={() => setSalesMode("gross")}>Gross</Button></div></div>{!daily.some((d) => d.value > 0) ? <p className="grid min-h-12 place-items-center text-center text-xs text-gray-500">{salesMode === "paid" ? "No paid sales in this range" : "No orders in this range"}</p> : <><div className="flex h-36 items-end gap-1">{daily.map((d, i) => <div key={i} title={`${d.label}: ${money(d.value)}`} className={`flex-1 rounded-t ${d.value ? "bg-primary/70 hover:bg-primary" : "bg-gray-200 dark:bg-white/10"}`} style={{ height: `${Math.max(3, d.value / maxDaily * 100)}%` }} />)}</div><div className="mt-2 flex justify-between text-[10px] text-gray-400"><span>{daily[0]?.label}</span><span>{daily.at(-1)?.label}</span></div></>}</div>

      </div>
      <section aria-label="Alerts" className="order-6 rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/8 dark:bg-white/4"><h3 className="mb-3 font-bold">Alerts</h3>{lowStock.slice(0, 4).map((product) => <p key={product.id} className="py-1 text-xs text-amber-600">{product.stock === 0 ? "Out of stock" : "Low stock"}: {product.name} ({product.stock})</p>)}{alertOrders.slice(0, 6).map((order) => <p key={order.id} className="py-1 text-xs text-gray-500">#{order.id.slice(0, 6)} ? Confirmed, not sent</p>)}{!alertOrders.length && !lowStock.length && <p className="text-xs text-gray-400">No alerts</p>}</section>
      <div className="order-7"><SetupChecklist config={config} compact trackingRevision={trackingRevision} /></div>
      <details className="order-8 rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/8 dark:bg-white/4" onToggle={(event) => { const element = event.currentTarget; if (element.open && !insightsData) api("/api/admin/dashboard/insights", token).then((response) => response.ok ? response.json() : Promise.reject()).then(setInsightsData).catch(() => setInsightsData({ hotProducts: [], repeatCustomers: [] })); }}><summary className="min-h-11 cursor-pointer content-center font-semibold">More insights</summary><div className="grid gap-4 pt-3 sm:grid-cols-2"><div><h3 className="mb-2 font-bold">Hot products</h3>{(insightsData?.hotProducts ?? []).map(([name, qty]) => <p key={name} className="flex justify-between py-1 text-xs"><span>{name}</span><b>{qty} sold</b></p>)}{!insightsData?.hotProducts.length && <p className="text-xs text-gray-400">No sales yet</p>}</div><div><h3 className="mb-2 font-bold">Repeat customers</h3>{(insightsData?.repeatCustomers ?? []).map((customer, index) => <p key={index} className="flex justify-between py-1 text-xs"><span>{customer.name}</span><b>{customer.count} orders</b></p>)}{!insightsData?.repeatCustomers.length && <p className="text-xs text-gray-400">No repeat customers yet</p>}</div></div></details>

      <div className="order-3 bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-display font-bold text-gray-900 dark:text-white">Recent Orders</h3>
          <button type="button" className="min-h-11 text-xs font-semibold text-primary" onClick={() => onNavigate("orders")}>View all orders</button>
        </div>

        {!orders.length ? (
          <p className="text-sm text-gray-400 dark:text-slate-500">No orders placed yet.</p>
        ) : (
          <><div className="space-y-3 md:hidden">{orders.map((order) => { const phone = order.shippingDetails?.phone || ""; const wa = bdWa(phone); return <article key={order.id} className="rounded-xl border border-gray-100 p-3 dark:border-white/8"><div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="font-mono text-xs font-bold text-primary">#{order.id.slice(0, 8)}</p><p className="truncate text-sm font-semibold">{order.shippingDetails?.name ?? "Guest"}</p><p className="text-xs text-gray-500">{phone || "No phone"}</p></div><div className="shrink-0 text-right"><p className="whitespace-nowrap text-sm font-bold">{money(order.totalAmount)}</p><span className={`inline-flex rounded-full px-2 py-1 text-[10px] font-bold ${order.paymentStatus === "PAID" ? "bg-emerald/10 text-emerald" : "bg-amber/10 text-amber"}`}>{order.paymentStatus}</span></div></div><p className="mt-2 text-xs text-gray-500">{new Date(order.createdAt).toLocaleDateString("en-US", { timeZone: "Asia/Dhaka" })}</p><Select aria-label={`Status for order ${order.id.slice(0, 8)}`} selectedKeys={[order.status]} onChange={(event) => updateOrderStatus(order.id, event.target.value, order.paymentStatus)} className="mt-2 min-h-11 w-full">{["PENDING", "HOLD", "CONFIRMED", "PACKED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED", "EXCHANGE"].map((status) => <SelectItem key={status}>{STATUS_LABEL[status] ?? status}</SelectItem>)}</Select><div className="mt-2 grid grid-cols-2 gap-2">{order.paymentStatus !== "PAID" && <Button size="sm" className="min-h-11" onPress={() => updateOrderStatus(order.id, order.status, "PAID")}>Mark Paid</Button>}{phone && <a className="inline-flex min-h-11 items-center justify-center rounded-xl border px-3 text-sm font-semibold" href={`tel:${phone}`}>Call</a>}{wa && <a className="col-span-2 inline-flex min-h-11 items-center justify-center rounded-xl border border-emerald-200 px-3 text-sm font-semibold text-emerald-700" target="_blank" rel="noreferrer" href={`https://wa.me/${wa}`}>WhatsApp</a>}</div></article>; })}<Button size="sm" variant="flat" className="min-h-11 w-full" onPress={() => onNavigate("orders")}>View all orders</Button></div><div className="hidden overflow-x-auto md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 dark:border-white/8">
                  {["Order", "Customer", "Date", "Total", "Payment", "Status", "Actions"].map((h) => (
                    <th key={h} className="text-left py-2 px-3 text-xs font-semibold text-gray-400 dark:text-slate-500 uppercase tracking-wider">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-white/4">
                {orders.map((order) => (
                  <tr key={order.id} className="hover:bg-gray-50 dark:hover:bg-white/3 transition-colors">
                    <td className="py-3 px-3 font-mono text-xs text-primary font-bold">#{order.id.slice(0, 8)}</td>
                    <td className="py-3 px-3">
                      <p className="font-medium text-gray-800 dark:text-slate-200 text-xs">{order.shippingDetails?.name ?? "Guest"}</p>
                      <p className="text-[10px] text-gray-400 dark:text-slate-500">{order.shippingDetails?.phone}</p>
                    </td>
                    <td className="py-3 px-3 text-gray-400 dark:text-slate-500 text-xs whitespace-nowrap">
                      {new Date(order.createdAt).toLocaleDateString()}
                    </td>
                    <td className="py-3 px-3 font-bold text-xs text-gray-800 dark:text-slate-200">{money(order.totalAmount)}</td>
                    <td className="py-3 px-3">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${order.paymentStatus === "PAID" ? "bg-emerald/10 text-emerald" : "bg-amber/10 text-amber"}`}>
                        {order.paymentStatus}
                      </span>
                    </td>
                    <td className="py-3 px-3">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusPill(order.status)}`}>{STATUS_LABEL[order.status] ?? order.status}</span>
                    </td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2">
                        <Select
                          size="sm"
                          aria-label="Order status"
                          selectedKeys={[order.status]}
                          onChange={(e) => updateOrderStatus(order.id, e.target.value, order.paymentStatus)}
                          className="w-32"
                        >
                          {["PENDING", "HOLD", "CONFIRMED", "PACKED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED", "EXCHANGE"].map((s) => (
                            <SelectItem key={s}>{STATUS_LABEL[s] ?? s}</SelectItem>
                          ))}
                        </Select>
                        <Button
                          size="sm"
                          variant={order.paymentStatus === "PAID" ? "solid" : "flat"}
                          color={order.paymentStatus === "PAID" ? "success" : "warning"}
                          onPress={() => updateOrderStatus(order.id, order.status, order.paymentStatus === "PAID" ? "UNPAID" : "PAID")}
                        >
                          {order.paymentStatus === "PAID" ? "Paid" : "Mark Paid"}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div></>
        )}
      </div>
    </div>
  );
}

/* ==================== MENU BUILDER ==================== */
function MenuBuilder({ config, save, saving }: { config: Config; save: (payload: object) => Promise<void>; saving: boolean }) {
  const navConfig = config.navigationConfig ?? { menus: [] };
  const menu = navConfig.menus[0] ?? { id: "primary", label: "Primary", location: "header", items: [] as MenuItem[] };
  const [title, setTitle] = useState(menu.label);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [pendingCat, setPendingCat] = useState("");

  const hasSavedMenu = (navConfig.menus?.[0]?.items?.length ?? 0) > 0;

  useEffect(() => {
    if (hasSavedMenu) {
      setItems(navConfig.menus[0].items);
    }
  }, [hasSavedMenu, navConfig]);

  const loadCats = () => {
    fetch(`${apiUrl}/api/categories`)
      .then((r) => r.json())
      .then((res) => {
        if (!Array.isArray(res)) return;
        setCategories(res);
        if (!hasSavedMenu && res.length) {
          setItems(
            res.slice(0, 4).map((c) => ({ id: `mi-${Date.now()}-${c.id}`, label: c.name, type: "category" as const, categoryId: c.id, children: [] }))
          );
        }
      })
      .catch(() => {});
  };
  useEffect(loadCats, []);

  const dispatch = (fn: (old: MenuItem[]) => MenuItem[]) => setItems(fn);

  const addCategory = (parentId: string, catId: string) => {
    const cat = categories.find((c) => c.id === catId);
    if (!cat) return;
    const node: MenuItem = { id: `mi-${Date.now()}`, label: cat.name, type: "category", categoryId: cat.id, children: [] };
    dispatch((tree) => {
      const carry = JSON.parse(JSON.stringify(tree)) as MenuItem[];
      if (!parentId) {
        carry.push(node);
        return carry;
      }
      const walk = (list: MenuItem[]) => {
        for (const n of list) {
          if (n.id === parentId) {
            n.children = [...n.children, node];
            return true;
          }
          if (walk(n.children)) return true;
        }
        return false;
      };
      walk(carry);
      return carry;
    });
  };

  const addCustom = (parentId: string) => {
    dispatch((tree) => {
      const node: MenuItem = { id: `mi-${Date.now()}`, label: "New link", type: "custom", href: "#", children: [] };
      const carry = JSON.parse(JSON.stringify(tree)) as MenuItem[];
      if (!parentId) {
        carry.push(node);
        return carry;
      }
      const walk = (list: MenuItem[]) => {
        for (const n of list) {
          if (n.id === parentId) {
            n.children = [...n.children, node];
            return true;
          }
          if (walk(n.children)) return true;
        }
        return false;
      };
      walk(carry);
      return carry;
    });
  };

  const updateLabel = (id: string, label: string) =>
    setItems((tree) => {
      const walk = (list: MenuItem[]) => {
        for (const n of list) {
          if (n.id === id) {
            n.label = label;
            if (n.type === "custom" && !n.href?.startsWith("/")) n.href = label.replace(/[^a-z0-9/-]+/gi, "-").toLowerCase();
            return;
          }
          walk(n.children);
        }
      };
      const carry = JSON.parse(JSON.stringify(tree)) as MenuItem[];
      walk(carry);
      return carry;
    });

  const updateHref = (id: string, href: string) =>
    setItems((tree) => {
      const walk = (list: MenuItem[]) => {
        for (const n of list) {
          if (n.id === id) {
            n.href = href;
            return;
          }
          walk(n.children);
        }
      };
      const carry = JSON.parse(JSON.stringify(tree)) as MenuItem[];
      walk(carry);
      return carry;
    });

  const removeItem = (id: string) =>
    setItems((tree) => {
      const prune = (list: MenuItem[]): MenuItem[] => list.filter((n) => n.id !== id).map((n) => ({ ...n, children: prune(n.children) }));
      return prune(tree);
    });

  const move = (id: string, dir: -1 | 1) =>
    setItems((tree) => {
      const carry = JSON.parse(JSON.stringify(tree)) as MenuItem[];
      const walk = (list: MenuItem[]) => {
        const idx = list.findIndex((n) => n.id === id);
        if (idx >= 0) {
          const target = idx + dir;
          if (target >= 0 && target < list.length) {
            const [it] = list.splice(idx, 1);
            list.splice(target, 0, it);
          }
          return true;
        }
        for (const n of list) if (n.children.length && walk(n.children)) return true;
        return false;
      };
      walk(carry);
      return carry;
    });

  const indent = (id: string, dir: -1 | 1) =>
    setItems((tree) => {
      const carry = JSON.parse(JSON.stringify(tree)) as MenuItem[];
      const walk = (list: MenuItem[], parentList: MenuItem[] | null, parent: MenuItem | null): boolean => {
        for (let i = 0; i < list.length; i++) {
          const n = list[i];
          if (n.id === id) {
            if (dir === 1) {
              const prev = list[i - 1];
              if (prev) {
                list.splice(i, 1);
                prev.children = [...prev.children, n];
              }
            } else {
              if (parent && parentList) {
                const pIdx = parentList.indexOf(parent);
                const [it] = list.splice(i, 1);
                parentList.splice(pIdx + 1, 0, it);
              }
            }
            return true;
          }
          if (walk(n.children, list, n)) return true;
        }
        return false;
      };
      walk(carry, null, null);
      return carry;
    });

  const renderItem = (n: MenuItem, depth: number) => (
    <li key={n.id} className="py-1">
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-gray-200 dark:border-white/8 bg-white dark:bg-white/4 px-2 py-1.5" style={{ marginLeft: depth * 22 }}>
        <span className="w-6 text-right font-mono text-xs text-gray-300">{depth}</span>
        <Input labelPlacement="outside"
          size="sm"
          aria-label="Menu item label"
          value={n.label}
          onValueChange={(v) => updateLabel(n.id, v)}
          className="w-44"
        />
        {n.type === "custom" && (
          <Input labelPlacement="outside"
            size="sm"
            aria-label="Menu item link"
            value={n.href ?? ""}
            onValueChange={(v) => updateHref(n.id, v)}
            placeholder="/link"
            className="w-36"
          />
        )}
        {n.type === "category" && (
          <span className="rounded bg-primary/10 px-2 py-1 text-[0.7rem] font-semibold text-primary">Category</span>
        )}
        <div className="flex items-center gap-0.5">
          <button type="button" title="Indent (sub)" onClick={() => indent(n.id, 1)} className="icon-square-btn w-7 h-7 rounded-md bg-gray-100 dark:bg-white/5 text-gray-500 hover:bg-primary/10 hover:text-primary text-xs font-bold">→</button>
          <button type="button" title="Outdent" onClick={() => indent(n.id, -1)} className="icon-square-btn w-7 h-7 rounded-md bg-gray-100 dark:bg-white/5 text-gray-500 hover:bg-primary/10 hover:text-primary text-xs font-bold">←</button>
          <button type="button" title="Move up" onClick={() => move(n.id, -1)} className="icon-square-btn w-7 h-7 rounded-md bg-gray-100 dark:bg-white/5 text-gray-500 hover:bg-primary/10 hover:text-primary text-xs font-bold">↑</button>
          <button type="button" title="Move down" onClick={() => move(n.id, 1)} className="icon-square-btn w-7 h-7 rounded-md bg-gray-100 dark:bg-white/5 text-gray-500 hover:bg-primary/10 hover:text-primary text-xs font-bold">↓</button>
          <button type="button" title="Delete" onClick={() => removeItem(n.id)} className="icon-square-btn w-7 h-7 rounded-md bg-rose-50 text-rose-500 hover:bg-rose-500 hover:text-white text-xs font-bold">×</button>
        </div>
      </div>
      {n.children.length > 0 && <ul className="mt-1 space-y-1">{n.children.map((c) => renderItem(c, depth + 1))}</ul>}
    </li>
  );

  const saveMenu = () => {
    save({
      navigationConfig: { menus: [{ id: menu.id, label: title, location: menu.location, items }] },
    } as object);
  };

  return (
    <div className="space-y-5 max-w-4xl">
      <div>
        <h3 className="font-display font-bold text-gray-900 dark:text-white">Menu Builder</h3>
        <p className="text-sm text-gray-400 dark:text-slate-500">
          Build a multi-level navigation menu. Nested sub-menus show as dropdowns in the header.
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-3 bg-white dark:bg-white/4 rounded-xl border border-gray-200 dark:border-white/8 p-4">
        <Input labelPlacement="outside" label="Menu title" value={title} onValueChange={setTitle} className="max-w-xs" />
        <Select
          label="Add a category"
          placeholder="Pick category..."
          className="max-w-xs"
          selectedKeys={pendingCat ? [pendingCat] : []}
          onSelectionChange={(keys) => setPendingCat(Array.from(keys)[0] as string || "")}
        >
          {categories.map((c) => (
            <SelectItem key={c.id} textValue={c.name}>{c.name}</SelectItem>
          ))}
        </Select>
        <button onClick={() => {
          if (pendingCat) {
            addCategory("", pendingCat);
            setPendingCat("");
          }
        }} className="h-10 px-4 bg-gray-100 dark:bg-white/6 text-gray-700 dark:text-slate-300 text-sm font-bold rounded-xl hover:bg-primary/10 hover:text-primary transition-colors">
          Add
        </button>
        <button onClick={() => addCustom("")} className="h-10 px-4 bg-gray-100 dark:bg-white/6 text-gray-700 dark:text-slate-300 text-sm font-bold rounded-xl hover:bg-primary/10 hover:text-primary transition-colors">
          + Custom link
        </button>
      </div>

      {items.length === 0 ? (
        <p className="text-sm text-gray-400 dark:text-slate-500 rounded-xl border border-dashed border-gray-200 dark:border-white/8 p-8 text-center">
          No menu items yet. Start by adding a category or a custom link above.
        </p>
      ) : (
        <>
          {!hasSavedMenu && (
            <p className="text-xs text-gray-400 dark:text-slate-500">
              নোট: ক্যাটাগরি বা সাব-ক্যাটাগরিতে ক্লিক করলে সেটি সিলেক্ট হবে (টিক নট)। পরিবর্তন শেষে Save Menu-তে ক্লিক করুন।
            </p>
          )}
          <ul className="space-y-1">{items.map((n) => renderItem(n, 0))}</ul>
        </>
      )}

      <div className="flex items-center gap-3">
        <Button color="primary" onPress={saveMenu} isLoading={saving} className="font-bold">
          Save Menu
        </Button>
        <span className="text-xs text-gray-400">Use → to nest an item under the one above it.</span>
      </div>
    </div>
  );
}

/* ==================== PRODUCTS ==================== */
function AdminProducts({ token, adminTheme, addSignal = 0 }: { token: string; adminTheme: "light" | "dark"; addSignal?: number }) {
  const productFormRef = useRef<HTMLFormElement | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [productsPage, setProductsPage] = useState(1);
  const [productsHasMore, setProductsHasMore] = useState(false);
  const [productsLoadingMore, setProductsLoadingMore] = useState(false);
  const [archivedProducts, setArchivedProducts] = useState<{ id: string; name: string; deletedAt: string }[]>([]);
  const [showArchivedProducts, setShowArchivedProducts] = useState(false);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedCategoryIds, setSelectedCategoryIds] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [quickAdd, setQuickAdd] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [copySource, setCopySource] = useState<Product | null>(null);
  const [uploading, setUploading] = useState(false);
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const [mediaPickerLoading, setMediaPickerLoading] = useState(false);
  const [mediaItems, setMediaItems] = useState<{ url: string; filename: string; altText?: string | null }[]>([]);
  const [gallery, setGallery] = useState<{ id?: string; url: string; preview?: string; altText?: string; title?: string; isFeatured: boolean }[]>([]);
  const [productType, setProductType] = useState<"SIMPLE" | "VARIABLE">("SIMPLE");
  const [sameVariationPrice, setSameVariationPrice] = useState(false);
  const [manageStockQty, setManageStockQty] = useState(true);
  const [manualOutOfStock, setManualOutOfStock] = useState(false);
  const [sku, setSku] = useState("");
  const [productName, setProductName] = useState("");
  const [productSlug, setProductSlug] = useState("");
  const [productSlugEdited, setProductSlugEdited] = useState(false);
  const [basePrice, setBasePrice] = useState("");
  const [salePriceValue, setSalePriceValue] = useState("");
  const [attributes, setAttributes] = useState<ProductAttribute[]>([]);
  const [variations, setVariations] = useState<Variation[]>([]);
  const [defaultVariationId, setDefaultVariationId] = useState<string | null>(null);
  const [selectedVars, setSelectedVars] = useState<Set<string>>(new Set());
  const [expandedVar, setExpandedVar] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [productFilter, setProductFilter] = useState<"all" | "low" | "out" | "inactive">("all");
  const [lowStockThreshold, setLowStockThreshold] = useState(() => {
    if (typeof window === "undefined") return 5;
    const saved = window.localStorage.getItem("epic-low-stock-threshold");
    if (saved === null) return 5;
    const stored = Number(saved);
    return Number.isInteger(stored) && stored >= 0 ? stored : 5;
  });
  const [quickSaving, setQuickSaving] = useState<string | null>(null);
  const [formStep, setFormStep] = useState(1);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [seoTitle, setSeoTitle] = useState("");
  const [seoDescription, setSeoDescription] = useState("");
  const [weight, setWeight] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [productErrors, setProductErrors] = useState<Record<string, string>>({});
  const [formDirty, setFormDirty] = useState(false);
  const [generating, setGenerating] = useState(false);

  useLayoutEffect(() => {
    const form = productFormRef.current;
    if (!form) return;
    const dark = adminTheme === "dark";
    const fieldBg = dark ? "#18181b" : "#ffffff";
    const fieldBorder = dark ? "#3f3f46" : "#cbd5e1";
    const textColor = dark ? "#f4f4f5" : "#0f172a";
    const applyFieldStyles = () => {
      form.querySelectorAll<HTMLElement>('[data-slot="input-wrapper"]').forEach((wrapper) => {
        wrapper.style.setProperty("background-color", fieldBg, "important");
        wrapper.style.setProperty("background-image", "none", "important");
        wrapper.style.setProperty("border", `1px solid ${fieldBorder}`, "important");
        wrapper.style.setProperty("box-shadow", "none", "important");
        wrapper.querySelectorAll<HTMLElement>('[data-slot="inner-wrapper"]').forEach((inner) => {
          inner.style.setProperty("border", "0", "important");
          inner.style.setProperty("outline", "0", "important");
          inner.style.setProperty("box-shadow", "none", "important");
          inner.style.setProperty("background", "transparent", "important");
        });
        wrapper.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea").forEach((input) => {
          input.style.setProperty("border", "0", "important");
          input.style.setProperty("outline", "0", "important");
          input.style.setProperty("box-shadow", "none", "important");
          input.style.setProperty("background", "transparent", "important");
          input.style.setProperty("color", textColor, "important");
          input.style.setProperty("-webkit-text-fill-color", textColor, "important");
          input.style.setProperty("caret-color", dark ? "#c4b5fd" : "#4f46e5", "important");
        });
      });
      form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
        'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="file"]):not([data-slot="input"]), textarea:not([data-slot="input"]), select',
      ).forEach((input) => {
        input.style.setProperty("background-color", fieldBg, "important");
        input.style.setProperty("color", textColor, "important");
        input.style.setProperty("border-color", fieldBorder, "important");
        input.style.setProperty("color-scheme", dark ? "dark" : "light");
      });
      form.querySelectorAll<HTMLElement>('[data-slot="trigger"]').forEach((trigger) => {
        trigger.style.setProperty("background-color", fieldBg, "important");
        trigger.style.setProperty("color", textColor, "important");
        trigger.style.setProperty("border-color", fieldBorder, "important");
        trigger.style.setProperty("box-shadow", "none", "important");
      });
    };
    applyFieldStyles();
    const observer = new MutationObserver(applyFieldStyles);
    observer.observe(form, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [adminTheme, creating, formStep, advancedOpen, productType, variations.length]);

  const variationKey = (v: Variation) =>
    [...v.attributes]
      .sort((a, b) => a.attributeId.localeCompare(b.attributeId))
      .map((a) => `${a.attributeId}:${a.valueId}`)
      .join("|");

  const load = (page = 1, append = false) =>
    Promise.all([
      api(`/api/admin/products?page=${page}&limit=40${search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ""}`, token).then((r) => r.json()),
      api("/api/admin/categories", token).then((r) => r.json()),
    ])
      .then(([p, c]) => {
        if (Array.isArray(p.items)) { setProducts((current) => append ? [...current, ...p.items] : p.items); setProductsPage(page); setProductsHasMore(Boolean(p.hasMore)); }
        if (Array.isArray(c)) setCategories(c);
      })
      .catch(() => toast.error("Could not load products"));

  useEffect(() => {
    load();
  }, [token, search]);

  useEffect(() => {
    if (!creating || !formDirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [creating, formDirty]);

  const filtered = products.filter(
    (p) =>
      (!categoryFilter || p.categoryId === categoryFilter || p.categoryLinks?.some((link) => link.categoryId === categoryFilter)) &&
      (p.name.toLowerCase().includes(search.toLowerCase()) || p.category?.name.toLowerCase().includes(search.toLowerCase())) &&
      (productFilter === "all" || (productFilter === "inactive" ? !p.isActive : productFilter === "out" ? p.stock <= 0 : p.manageStock !== false && p.stock > 0 && p.stock <= lowStockThreshold))
  );

  function startCreate() {
    setFormDirty(false);
    setEditingProduct(null);
    setCopySource(null);
    setSelectedCategoryIds([]);
    setProductName("");
    setProductSlug("");
    setProductSlugEdited(false);
    setFormStep(1);
    setProductErrors({});
    setSeoTitle("");
    setSeoDescription("");
    setWeight("");
    setAdvancedOpen(false);
    setGallery([]);
    setProductType("SIMPLE");
    setSameVariationPrice(true);
    setManageStockQty(false);
    setManualOutOfStock(false);
    setSku("");
    setBasePrice("");
    setSalePriceValue("");
    setAttributes([]);
    setVariations([]);
    setDefaultVariationId(null);
    setSelectedVars(new Set());
    setExpandedVar(null);
    setQuickAdd(true);
    setCreating(true);
  }

  useEffect(() => { if (addSignal > 0) startCreate(); }, [addSignal]);

  function startEdit(p: Product, duplicate = false) {
    setFormDirty(false);
    setEditingProduct(duplicate ? null : p);
    setCopySource(duplicate ? p : null);
    setSelectedCategoryIds(p.categoryLinks?.map((link) => link.categoryId) ?? [p.categoryId]);
    setProductName(duplicate ? `${p.name} (Copy)` : p.name);
    setProductSlug(duplicate ? slugFromName(`${p.name}-copy`) : p.slug);
    setFormStep(1);
    setProductErrors({});
    setSeoTitle(p.seoTitle ?? "");
    setSeoDescription(p.seoDescription ?? "");
    setWeight(p.weight ?? "");
    setAdvancedOpen(false);
    setProductSlugEdited(duplicate);
    const details = Array.isArray(p.imagesDetails) && p.imagesDetails.length
      ? p.imagesDetails
      : p.images.map((url, i) => ({ id: "", url, altText: null as string | null, title: null as string | null, sortOrder: i, isFeatured: i === 0 }));
    const hasFeatured = details.some((d) => d.isFeatured);
    const sorted = [...details].sort((a, b) => a.sortOrder - b.sortOrder);
    setGallery(
      sorted.map((d) => ({
        id: d.id || undefined,
        url: d.url,
        altText: d.altText ?? undefined,
        title: d.title ?? undefined,
        isFeatured: hasFeatured ? d.isFeatured : d.sortOrder === 0,
      }))
    );
    setProductType(p.productType ?? "SIMPLE");
    setSameVariationPrice(Boolean(p.productType === "VARIABLE" && p.variations?.length && p.variations.every((v) => Math.abs(Number(v.price) - Number(p.price)) < 0.001)));
    setManageStockQty(p.manageStock !== false);
    setManualOutOfStock(p.manageStock === false && p.stock <= 0);
    setSku(duplicate ? (p.sku ? `${p.sku}-COPY-${Date.now().toString().slice(-5)}`.slice(0, 100) : "") : p.sku ?? "");
    setBasePrice(String(p.price ?? ""));
    setSalePriceValue(p.salePrice != null ? String(p.salePrice) : "");
    setAttributes(
      Array.isArray(p.attributes)
        ? p.attributes.map((a) => ({
            id: a.id,
            name: a.name,
            values: (a.values ?? []).map((v) => ({ id: v.id, value: v.value, colorSwatch: v.colorSwatch ?? null, image: v.image ?? null })),
          }))
        : []
    );
    setVariations(
      Array.isArray(p.variations)
        ? p.variations.map((v) => ({
            ...v,
            price: String(v.price),
            salePrice: v.salePrice !== null && v.salePrice !== undefined ? String(v.salePrice) : null,
            weight: v.weight !== null && v.weight !== undefined ? String(v.weight) : null,
            gallery: v.gallery ?? null,
            isDefault: p.defaultVariationId === v.id,
          }))
        : []
    );
    setDefaultVariationId(p.defaultVariationId ?? null);
    setSelectedVars(new Set());
    setExpandedVar(null);
    setCreating(true);
  }

  async function uploadFiles(files: File[]) {
    setUploading(true);
    setUploadProgress(0);
    let added = 0;
    const compress = async (file: File) => {
      if (!file.type.startsWith("image/") || file.size < 900_000) return file;
      const bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
      const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Image compression failed")), "image/webp", 0.82));
      return new File([blob], file.name.replace(/\.[^.]+$/, ".webp"), { type: "image/webp", lastModified: Date.now() });
    };
    const uploads = files.map(async (originalFile, fileIndex) => {
      const file = await compress(originalFile);
      const preview = URL.createObjectURL(file);
      const form = new FormData();
      form.append("image", file);
      const data = await new Promise<{ url?: string; error?: string }>((resolve, reject) => {
        const request = new XMLHttpRequest(); request.open("POST", apiUrl + "/api/admin/upload"); request.withCredentials = true;
        request.upload.onprogress = (event) => { if (event.lengthComputable) setUploadProgress(Math.round(((fileIndex + event.loaded / event.total) / files.length) * 100)); };
        request.onerror = () => reject(new Error("Image upload failed"));
        request.onload = () => { let result: { url?: string; error?: string } = {}; try { result = JSON.parse(request.responseText); } catch {} if (request.status >= 200 && request.status < 300) resolve(result); else reject(new Error(result.error ?? "Image upload failed")); };
        request.send(form);
      });
      if (!data.url) {
        URL.revokeObjectURL(preview);
        throw new Error(data.error ?? "Image upload failed");
      }
      return { url: data.url, preview };
    });
    const results = await Promise.allSettled(uploads);
    for (const r of results) {
      if (r.status === "fulfilled") {
        setGallery((current) => [
          ...current,
          { url: r.value.url, preview: r.value.preview, isFeatured: current.length === 0 || (current.length > 0 && !current.some((g) => g.isFeatured)) },
        ]);
        added++;
      } else {
        toast.error(r.reason instanceof Error ? r.reason.message : "Upload failed");
      }
    }
    setUploading(false);
    setUploadProgress(0);
    if (added) toast.success(`${added} image${added > 1 ? "s" : ""} uploaded`);
  }

  async function pickImages(event: React.ChangeEvent<HTMLInputElement>) {
    const files = event.target.files ? Array.from(event.target.files) : [];
    if (!files.length) return;
    await uploadFiles(files);
    event.target.value = "";
  }

  async function openMediaPicker() {
    setMediaPickerOpen((open) => !open);
    if (mediaItems.length) return;
    setMediaPickerLoading(true);
    try {
      const response = await api("/api/admin/media", token);
      const result = await response.json();
      const items = Array.isArray(result) ? result : result?.items;
      if (!response.ok || !Array.isArray(items)) throw new Error(result?.error ?? "Could not load image library");
      setMediaItems(items);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not load image library");
    } finally {
      setMediaPickerLoading(false);
    }
  }

  function addExistingImage(image: { url: string; filename: string }) {
    setGallery((current) => {
      if (current.some((item) => item.url === image.url)) return current;
      return [...current, { url: image.url, title: image.filename, isFeatured: current.length === 0 || !current.some((item) => item.isFeatured) }];
    });
  }

  function removeImage(idx: number) {
    setGallery((current) => {
      const next = current.filter((_, i) => i !== idx);
      if (!next.some((g) => g.isFeatured) && next.length) next[0].isFeatured = true;
      return next;
    });
  }

  function setFeatured(idx: number) {
    setGallery((current) => current.map((g, i) => ({ ...g, isFeatured: i === idx })));
  }

  function moveImage(idx: number, dir: -1 | 1) {
    setGallery((current) => {
      const target = idx + dir;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const tmp = next[idx];
      next[idx] = next[target];
      next[target] = tmp;
      return next;
    });
  }

  function updateMeta(idx: number, patch: Partial<{ altText: string; title: string }>) {
    setGallery((current) => current.map((g, i) => (i === idx ? { ...g, ...patch } : g)));
  }

  function addAttribute() {
    setAttributes((current) => [...current, { id: `a${Date.now()}${Math.random().toString(36).slice(2, 6)}`, name: "", values: [] }]);
  }

  function removeAttribute(aIndex: number) {
    setAttributes((current) => {
      const removed = current[aIndex];
      const next = current.filter((_, i) => i !== aIndex);
      const removedValueIds = new Set(removed.values.map((v) => v.id));
      const removedAttrId = removed.id;
      setVariations((vs) =>
        vs
          .map((v) => ({ ...v, attributes: v.attributes.filter((a) => a.attributeId !== removedAttrId && !removedValueIds.has(a.valueId)) }))
          .filter((v) => v.attributes.length > 0)
      );
      return next;
    });
  }

  function updateAttributeName(aIndex: number, name: string) {
    setAttributes((current) => current.map((a, i) => (i === aIndex ? { ...a, name } : a)));
  }

  function addAttributeValue(aIndex: number) {
    setAttributes((current) =>
      current.map((a, i) =>
        i === aIndex ? { ...a, values: [...a.values, { id: `v${Date.now()}${Math.random().toString(36).slice(2, 6)}`, value: "" }] } : a
      )
    );
  }

  function removeAttributeValue(aIndex: number, vIndex: number) {
    setAttributes((current) => {
      const removedId = current[aIndex].values[vIndex].id;
      const next = current.map((a, i) => (i === aIndex ? { ...a, values: a.values.filter((_, j) => j !== vIndex) } : a));
      setVariations((vs) => vs.map((v) => ({ ...v, attributes: v.attributes.filter((x) => x.valueId !== removedId) })).filter((v) => v.attributes.length > 0));
      return next;
    });
  }

  function updateAttributeValue(aIndex: number, vIndex: number, patch: Partial<AttributeValue>) {
    setAttributes((current) =>
      current.map((a, i) =>
        i === aIndex ? { ...a, values: a.values.map((val, j) => (j === vIndex ? { ...val, ...patch } : val)) } : a
      )
    );
  }

  function uid() {
    return `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  }

  function generateVariationsFromAttributes() {
    const validAttrs = attributes.filter((a) => a.name.trim() && a.values.some((v) => v.value.trim()));
    if (validAttrs.length < 1) {
      toast.error("Add attributes with values first (e.g. Color → Black, White)");
      return;
    }
    setGenerating(true);
    const clean = validAttrs.map((a) => ({
      id: a.id,
      name: a.name.trim(),
      values: a.values.filter((v) => v.value.trim()).map((v) => ({ ...v, value: v.value.trim() })),
    }));
    let combos: { parts: string[]; attributeValueIds: Record<string, string> }[] = [{ parts: [], attributeValueIds: {} }];
    for (const attr of clean) {
      const next: typeof combos = [];
      for (const combo of combos) {
        for (const val of attr.values) {
          next.push({
            parts: [...combo.parts, val.value],
            attributeValueIds: { ...combo.attributeValueIds, [attr.id]: val.id },
          });
        }
      }
      combos = next;
    }

    // Preserve previously edited data for combos that already exist
    const existingMap = new Map<string, Variation>();
    variations.forEach((v) => existingMap.set(variationKey(v), v));

    const basePriceValue = Number(basePrice || 0);
    const generated: Variation[] = combos.map((combo) => {
      const key = Object.entries(combo.attributeValueIds)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([attrId, valueId]) => `${attrId}:${valueId}`)
        .join("|");
      const existing = existingMap.get(key);
      const attrs = Object.entries(combo.attributeValueIds).map(([attributeId, valueId]) => ({ attributeId, valueId }));
      if (existing) {
        return { ...existing, attributes: attrs };
      }
      const name = combo.parts.join(" / ");
      const skuBase = [sku, ...combo.parts].filter(Boolean).map((s) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/(^-|-$)/g, "").toUpperCase()).join("-");
      return {
        id: uid(),
        name,
        sku: skuBase || null,
        price: String(basePriceValue || 0),
        salePrice: null,
        stock: 1,
        manageStock: false,
        weight: null,
        image: null,
        gallery: null,
        description: null,
        status: "active" as const,
        isDefault: false,
        attributes: attrs,
      };
    });
    setVariations(generated);
    setGenerating(false);
    toast.success(`Generated ${generated.length} variation${generated.length > 1 ? "s" : ""}`);
  }

  function updateVariation(vid: string, patch: Partial<Variation>) {
    setVariations((current) => current.map((v) => (v.id === vid ? { ...v, ...patch } : v)));
  }

  function duplicateVariation(vid: string) {
    setVariations((current) => {
      const src = current.find((v) => v.id === vid);
      if (!src) return current;
      const copy: Variation = {
        ...src,
        id: uid(),
        name: `${src.name} (Copy)`,
        sku: src.sku ? `${src.sku}-COPY` : null,
        isDefault: false,
      };
      return [...current, copy];
    });
  }

  function removeVariation(vid: string) {
    setVariations((current) => {
      const next = current.filter((v) => v.id !== vid);
      setDefaultVariationId((d) => (d === vid ? null : d));
      return next;
    });
  }

  function toggleSelectVar(vid: string) {
    setSelectedVars((current) => {
      const next = new Set(current);
      if (next.has(vid)) next.delete(vid);
      else next.add(vid);
      return next;
    });
  }

  function toggleSelectAllVars(checked: boolean) {
    setSelectedVars(checked ? new Set(variations.map((v) => v.id)) : new Set());
  }

  function bulkApply(action: "setPrice" | "setSalePrice" | "setStock" | "enable" | "disable" | "delete", value?: number) {
    if (!selectedVars.size) return toast.error("Select at least one variation first");
    setVariations((current) => {
      let next = [...current];
      if (action === "delete") {
        next = next.filter((v) => !selectedVars.has(v.id));
      } else if (action === "setPrice") {
        next = next.map((v) => (selectedVars.has(v.id) ? { ...v, price: String(value ?? 0) } : v));
      } else if (action === "setSalePrice") {
        next = next.map((v) => (selectedVars.has(v.id) ? { ...v, salePrice: value ? String(value) : null } : v));
      } else if (action === "setStock") {
        next = next.map((v) => (selectedVars.has(v.id) ? { ...v, stock: Math.max(0, Math.floor(value ?? 0)) } : v));
      } else if (action === "enable") {
        next = next.map((v) => (selectedVars.has(v.id) ? { ...v, status: "active" as const } : v));
      } else if (action === "disable") {
        next = next.map((v) => (selectedVars.has(v.id) ? { ...v, status: "disabled" as const } : v));
      }
      return next;
    });
    setSelectedVars(new Set());
  }

  async function saveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") || "").trim();
    const rawPrice = String(form.get("price") ?? "").trim();
    const errors: Record<string, string> = {};
    if (name.length < 2) errors.name = "Enter a product name of at least 2 characters.";
    const effectiveCategoryIds = selectedCategoryIds.length ? selectedCategoryIds : (quickAdd && categories.length ? [categoryOptions(categories)[0].id] : []);
    if (!effectiveCategoryIds.length) errors.category = "Choose at least one category.";
    if (!rawPrice || !Number.isFinite(Number(rawPrice)) || Number(rawPrice) < 0) errors.price = "Enter a valid regular price.";
    if (!gallery.length) errors.images = "Add at least one product image.";
    const rawStock = String(form.get("stock") ?? "");
    if (productType === "SIMPLE" && manageStockQty && rawStock && Number(rawStock) < 0) errors.stock = "Stock cannot be negative.";
    const cleanVariationCount = variations.filter((variation) => variation.status === "active" && variation.attributes.length > 0).length;
    if (productType === "VARIABLE" && (!attributes.some((attribute) => attribute.values.some((value) => value.value.trim())) || cleanVariationCount === 0)) errors.variations = "Add attributes and generate at least one active variation.";
    setProductErrors(errors);
    if (Object.keys(errors).length) {
      const firstField = Object.keys(errors)[0];
      setFormStep(firstField === "images" ? 2 : firstField === "stock" ? 3 : firstField === "variations" ? 4 : 1);
      requestAnimationFrame(() => document.getElementById(`product-field-${firstField}`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
      toast.error(Object.values(errors)[0]);
      return;
    }
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    const saveAsDraft = submitter?.value === "draft";
    const publishNow = submitter?.value === "publish";
    const rawSlug = String(form.get("slug") || "");
    const slug = slugFromName(rawSlug || name) || `product-${Date.now()}`;
    const toBdtNumber = (raw: string | null) => {
      if (!raw) return undefined;
      const cleaned = raw.replace(/[^0-9.]/g, "").replace(/\.(?=.*\.)/g, "");
      return cleaned ? Number(cleaned) : undefined;
    };
    const hasFeatured = gallery.some((g) => g.isFeatured);
    const imageDetails = gallery.map((g, index) => ({
      url: g.url,
      altText: g.altText?.trim() || null,
      title: g.title?.trim() || null,
      sortOrder: index,
      isFeatured: hasFeatured ? Boolean(g.isFeatured) : index === 0,
    }));
    const cleanAttributes = attributes
      .filter((a) => a.name.trim())
      .map((a) => ({
        id: a.id,
        name: a.name.trim(),
        values: a.values
          .filter((v) => v.value.trim())
          .map((v) => ({ id: v.id, value: v.value.trim(), colorSwatch: v.colorSwatch?.trim() || null, image: v.image || null })),
      }))
      .filter((a) => a.values.length > 0);
    const validValueIds = new Set(cleanAttributes.flatMap((a) => a.values.map((v) => v.id)));
    const cleanVariations = variations
      .filter((v) => v.attributes.length > 0 && v.attributes.every((x) => validValueIds.has(x.valueId)))
      .map((v) => ({
        id: v.id,
        name: v.name || v.attributes.map((x) => x.value?.value ?? "").join(" / "),
        sku: v.sku?.trim() || null,
        price: Number(String(v.price).replace(/[^0-9.]/g, "").replace(/\.(?=.*\.)/g, "")) || 0,
        salePrice: v.salePrice ? Number(String(v.salePrice).replace(/[^0-9.]/g, "").replace(/\.(?=.*\.)/g, "")) : null,
        stock: Math.max(0, Math.floor(Number(v.stock) || 0)),
        manageStock: v.manageStock,
        weight: v.weight ? v.weight.trim() : null,
        image: v.image || null,
        gallery: v.gallery && v.gallery.length ? v.gallery : null,
        description: v.description?.trim() || null,
        status: v.status,
        isDefault: v.isDefault || defaultVariationId === v.id,
        attributes: v.attributes.map((x) => ({ attributeId: x.attributeId, valueId: x.valueId })),
      }));
    const descriptionText = String(form.get("description") || "").trim();
    const longDescriptionText = form.get("longDescription") ? String(form.get("longDescription")) : undefined;
    const price = toBdtNumber(String(form.get("price") ?? ""));
    const salePrice = toBdtNumber(form.get("salePrice") ? String(form.get("salePrice")) : null);
    const stock = manageStockQty ? Math.max(0, Math.floor(Number(form.get("stock") || 0))) : manualOutOfStock ? 0 : 1;
    const images = imageDetails.map((i) => i.url);
    const productTypeValue = productType;
    const variationsPayload = productTypeValue === "VARIABLE" ? cleanVariations : undefined;
    const attributesPayload = productTypeValue === "VARIABLE" ? cleanAttributes : undefined;
    const payload = {
      categoryId: effectiveCategoryIds[0],
      categoryIds: effectiveCategoryIds,
      name,
      slug,
      description: descriptionText,
      longDescription: longDescriptionText,
      seoTitle: seoTitle.trim() || null,
      seoDescription: seoDescription.trim() || null,
      isActive: saveAsDraft ? false : publishNow ? true : (editingProduct?.isActive ?? true),
      price,
      salePrice,
      weight: weight ? Number(weight) : null,
      stock,
      manageStock: manageStockQty,
      images,
      imageDetails,
      sku: sku.trim() || undefined,
      productType: productTypeValue,
      attributes: attributesPayload,
      variations: variationsPayload,
    };
    try {
      const url = editingProduct ? `/api/admin/products/${editingProduct.id}` : "/api/admin/products";
      const method = editingProduct ? "PATCH" : "POST";
      const body = editingProduct
        ? { name, slug, categoryId: selectedCategoryIds[0], categoryIds: selectedCategoryIds, description: descriptionText, longDescription: longDescriptionText, seoTitle: seoTitle.trim() || null, seoDescription: seoDescription.trim() || null, isActive: saveAsDraft ? false : publishNow ? true : editingProduct.isActive, price, salePrice, weight: weight ? Number(weight) : null, stock, manageStock: manageStockQty, images, imageDetails, sku: sku.trim() || undefined, productType: productTypeValue, attributes: attributesPayload, variations: variationsPayload }
        : payload;
      const response = await api(url, token, { method, body: JSON.stringify(body) });
      const data = await response.json();
      if (!response.ok) {
        const detail = Array.isArray(data.details) ? ` — ${data.details.join(", ")}` : "";
        throw new Error(data.error + detail);
      }
      toast.success(saveAsDraft ? "Product saved as draft" : editingProduct ? "Product updated!" : "Product published!");
      setGallery([]);
      setEditingProduct(null);
      setCreating(false);
      load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save product");
    }
  }

  async function toggleActive(product: Product) {
    const response = await api("/api/admin/products/" + product.id, token, { method: "PATCH", body: JSON.stringify({ isActive: !product.isActive }) });
    if (response.ok) {
      toast.success("Product status updated");
      load();
    } else toast.error("Update failed");
  }

  async function quickSave(product: Product, patch: Record<string, unknown>) {
    setQuickSaving(product.id);
    try {
      const response = await api(`/api/admin/products/${product.id}`, token, { method: "PATCH", body: JSON.stringify(patch) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error ?? "Could not save quick edit");
      toast.success("Product updated");
      await load();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save product");
    } finally { setQuickSaving(null); }
  }

  function changeThreshold(value: number) {
    const next = Math.max(0, Math.floor(value || 0));
    setLowStockThreshold(next);
    try { window.localStorage.setItem("epic-low-stock-threshold", String(next)); } catch {}
  }

  function leaveProductForm() {
    if (creating && formDirty && !window.confirm("Leave this product form? Your unsaved changes will be lost.")) return;
    setEditingProduct(null); setCreating(false); setProductErrors({});
  }

  async function deleteProduct(product: Product) {
    if (!confirm(`Delete "${product.name}"?`)) return;
    const response = await api("/api/admin/products/" + product.id, token, { method: "DELETE" });
    if (response.ok) {
      toast.success("Product archived; restore it from Archived products");
      load();
    } else toast.error("Delete failed");
  }

  async function toggleArchivedProducts() {
    const next = !showArchivedProducts;
    setShowArchivedProducts(next);
    if (!next) return;
    const response = await api("/api/admin/products/archived", token);
    const data = await response.json();
    if (!response.ok) { toast.error(data.error || "Could not load archived products"); return; }
    setArchivedProducts(Array.isArray(data) ? data : []);
  }

  async function restoreProduct(id: string) {
    const response = await api(`/api/admin/products/${id}/restore`, token, { method: "POST" });
    if (!response.ok) { toast.error("Could not restore product"); return; }
    setArchivedProducts((items) => items.filter((item) => item.id !== id)); toast.success("Product restored"); load();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="hidden gap-1 bg-gray-100 dark:bg-white/5 p-1 rounded-xl md:flex">
          {(["list", "add"] as const).map((t) => (
            <button
              key={t}
              onClick={() => (t === "add" ? startCreate() : leaveProductForm())}
              className={`px-4 py-2 rounded-lg text-sm font-display font-semibold transition-all ${
                creating === (t === "add")
                  ? "bg-white dark:bg-[#1a1a2e] text-gray-900 dark:text-white shadow-sm"
                  : "text-gray-500 dark:text-slate-400 hover:text-gray-700 dark:hover:text-slate-300"
              }`}
            >
              {t === "list" ? "Product List" : (editingProduct ? "← Back to List" : "+ Add Product")}
            </button>
          ))}
        </div>
        {!creating && (
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <Button size="sm" variant="bordered" className="min-h-11" onPress={toggleArchivedProducts}>{showArchivedProducts ? "Active products" : "Archived products"}</Button>
            <div className="flex items-center gap-2 h-9 px-3 bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-xl">
              <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
              </svg>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, category..."
                className="w-full bg-transparent text-xs text-gray-700 outline-none placeholder-gray-400 dark:text-slate-200 dark:placeholder-slate-500 sm:w-44"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-9 rounded-xl border border-gray-200 dark:border-white/10 bg-white dark:bg-white/5 px-3 text-xs text-gray-700 dark:text-slate-200 outline-none focus:border-primary"
              aria-label="Filter by category"
            >
              <option value="">All categories ({products.length})</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.parentId ? `↳ ${c.name}` : c.name} ({products.filter((p) => p.categoryId === c.id || p.categoryLinks?.some((link) => link.categoryId === c.id)).length})
                </option>
              ))}
            </select>
            <select value={productFilter} onChange={(event) => setProductFilter(event.target.value as typeof productFilter)} aria-label="Filter product status" className="h-10 rounded-xl border border-gray-200 bg-white px-3 text-xs dark:border-white/10 dark:bg-white/5">
              <option value="all">All products</option><option value="low">Low stock</option><option value="out">Out of stock</option><option value="inactive">Inactive</option>
            </select>
            <label className="flex h-10 items-center gap-2 rounded-xl border border-gray-200 bg-white px-3 text-xs dark:border-white/10 dark:bg-white/5">
              Low stock at <input aria-label="Low stock threshold" type="number" min="0" value={lowStockThreshold} onChange={(event) => changeThreshold(Number(event.target.value))} className="w-14 bg-transparent text-right outline-none" />
            </label>
          </div>
        )}
      </div>

      {creating ? (
        <div className="product-form-card bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
          {editingProduct && (
            <div className="mb-4 flex items-center gap-2 text-sm">
              <FiEdit2 className="text-primary" />
              <span className="font-semibold text-gray-800 dark:text-slate-100">Editing: {editingProduct.name}</span>
              <button type="button" onClick={leaveProductForm} className="text-xs text-primary underline ml-2">cancel</button>
            </div>
          )}
          <form ref={productFormRef} key={editingProduct?.id ?? "new"} data-admin-theme={adminTheme} onSubmit={saveProduct} className="product-admin-form space-y-5" onClickCapture={() => setFormDirty(true)} onChange={() => { setFormDirty(true); setProductErrors({}); }}>
            {quickAdd && !editingProduct && (<div className="space-y-4 md:hidden">
              <h3 className="text-base font-bold">Quick Add</h3>
              <label className="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-gray-200 p-6 text-center dark:border-white/10"><span className="text-sm text-gray-500">{uploading ? "Uploading..." : gallery.length ? `${gallery.length} photo added - tap to add more` : "Add photo (camera or gallery)"}</span><input type="file" accept="image/*" multiple onChange={pickImages} hidden /></label>
              <Input classNames={productInputClassNames} labelPlacement="outside" label="Product Name" placeholder="Product name" value={productName} onValueChange={(value) => { setProductName(value); if (!productSlugEdited) setProductSlug(slugFromName(value)); }} />
              <div className="grid grid-cols-2 gap-3">
                <Input classNames={productInputClassNames} labelPlacement="outside" label="Price (BDT)" type="text" inputMode="decimal" placeholder="1500" value={basePrice} onValueChange={setBasePrice} />
                <Input classNames={productInputClassNames} labelPlacement="outside" label="Stock" type="number" min="0" placeholder="10" onValueChange={(v) => { setManageStockQty(true); const el=document.querySelector<HTMLInputElement>('input[name="stock"]'); if(el) el.value=v; }} />
              </div>
              <p className="text-xs text-gray-500">Category optional - first category is used if none selected in More details.</p>
              <button type="submit" value="publish" className="min-h-12 w-full rounded-xl bg-primary font-bold text-white">Publish</button>
              <button type="button" onClick={() => setQuickAdd(false)} className="min-h-11 w-full rounded-xl border font-semibold">More details</button>
            </div>)}
            <div className={quickAdd && !editingProduct ? "hidden md:block" : ""}>
            <div className="sticky top-0 z-20 -mx-2 rounded-xl bg-white/95 p-2 backdrop-blur dark:bg-[#11111a]/95 md:static md:bg-transparent md:p-0">
              <div className="product-step-tabs mb-2 grid grid-cols-5 gap-1 text-center text-[10px] sm:text-xs" aria-label="Product form steps">{["Basics", "Images", "Stock & type", "Variations", "Details"].map((label, index) => <button type="button" key={label} aria-current={formStep === index + 1 ? "step" : undefined} aria-label={`Step ${index + 1}: ${label}`} onClick={() => setFormStep(index + 1)} className={`product-step-tab min-h-11 rounded-lg px-1 ${formStep === index + 1 ? "bg-primary text-white" : "bg-gray-100 text-gray-500 dark:bg-white/5"}`}>{index + 1}. {label}</button>)}</div>
              <div className="h-1.5 overflow-hidden rounded-full bg-gray-100 dark:bg-white/10"><div className="h-full rounded-full bg-primary transition-all" style={{ width: `${formStep * 20}%` }} /></div>
              <p className="mt-1 text-right text-[10px] text-gray-500">{formStep <= 5 ? `Step ${formStep} of 5` : "Final review"} - data stays as you move between steps</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              <div id="product-field-name" className={formStep === 1 ? "" : "hidden md:block"}><Input classNames={productInputClassNames} labelPlacement="outside" label="Product Name" name="name" placeholder="Classic Cotton Shirt" value={productName} onValueChange={(value) => { setProductName(value); if (!productSlugEdited) setProductSlug(slugFromName(value)); }} />{productErrors.name && <p className="mt-1 text-xs text-rose-600">{productErrors.name}</p>}</div>
              <div className={formStep === 1 ? "" : "hidden md:block"}><Input classNames={productInputClassNames} labelPlacement="outside" label="Slug (Auto-generated from product name)" name="slug" placeholder="classic-cotton-shirt" value={productSlug} onValueChange={(value) => { setProductSlug(value); setProductSlugEdited(true); }} /></div>
              <Select
                className={formStep === 1 ? "" : "hidden md:block"}
                id="product-field-category"
                label="Categories"
                selectionMode="multiple"
                placeholder="Select one or more categories"
                selectedKeys={new Set(selectedCategoryIds)}
                onSelectionChange={(keys) => setSelectedCategoryIds(keys === "all" ? categoryOptions(categories).map((category) => category.id) : Array.from(keys).map(String))}
                description="Choose every category where this product should appear."
              >
                {categoryOptions(categories).map((category) => (
                  <SelectItem key={category.id}>{category.parentId ? `↳  ${category.name}` : category.name}</SelectItem>
                ))}
              </Select>
              {productErrors.category && <p className="text-xs text-rose-600">{productErrors.category}</p>}
              <div id="product-field-price" className={formStep === 1 ? "" : "hidden md:block"}><Input classNames={productInputClassNames} labelPlacement="outside" label="Regular Price (BDT)" name="price" type="text" inputMode="decimal" placeholder="1500" value={basePrice} onValueChange={(value) => { setBasePrice(value); if (sameVariationPrice) setVariations((current) => current.map((variation) => ({ ...variation, price: value || "0" }))); }} />{productErrors.price && <p className="mt-1 text-xs text-rose-600">{productErrors.price}</p>}</div>
              <div className={formStep === 1 ? "" : "hidden md:block"}><Input classNames={productInputClassNames} labelPlacement="outside" label="Sale Price (BDT)" name="salePrice" type="text" inputMode="decimal" placeholder="1200 (Optional)" value={salePriceValue} onValueChange={setSalePriceValue} /></div>
              {productType === "SIMPLE" ? <div id="product-field-stock" className={`flex flex-col justify-center gap-3 ${formStep === 3 ? "" : "hidden md:block"}`}>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-gray-700 dark:text-slate-200">Track stock quantity</p>
                    <p className="text-[11px] text-gray-400 dark:text-slate-500">Off = always available, no quantity needed</p>
                  </div>
                  <Switch size="sm" isSelected={manageStockQty} onValueChange={setManageStockQty} />
                </div>
                {manageStockQty ? (
                  <Input classNames={productInputClassNames} labelPlacement="outside" label="Stock Qty" name="stock" type="number" min="0" defaultValue={String(editingProduct?.stock ?? 10)} />
                ) : (
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm text-gray-600 dark:text-slate-300">Out of stock</span>
                    <Switch size="sm" isSelected={manualOutOfStock} onValueChange={setManualOutOfStock} />
                  </div>
                )}
              </div> : <div className="flex items-center rounded-xl border border-gray-100 p-3 text-xs text-gray-500 dark:border-white/8 dark:text-slate-400">Stock is controlled per variation below.</div>}
            </div>

            <div className={formStep === 5 ? "space-y-4" : "hidden md:block md:space-y-4"}>
      <RichTextEditor name="description" label="Short Description" placeholder="One or two crisp sentences for cards, search and quick glance..." defaultValue={(editingProduct ?? copySource)?.description ?? ""} />
              <RichTextEditor name="longDescription" label="Long Description (Full Details)" placeholder="Extended description for the product page — materials, care, shipping, what's in the box..." defaultValue={(editingProduct ?? copySource)?.longDescription ?? ""} />
            <div className="rounded-xl border border-gray-200 p-3 dark:border-white/10"><button type="button" onClick={() => setAdvancedOpen((open) => !open)} className="min-h-11 font-semibold">{advancedOpen ? "−" : "+"} Advanced - SKU, weight and SEO</button>{advancedOpen && <div className="grid gap-3 pt-2 sm:grid-cols-2"><input value={sku} onChange={(event) => setSku(event.target.value)} placeholder="Product SKU" aria-label="Product SKU" className="min-h-11 rounded-lg border px-3 text-sm dark:border-white/10 dark:bg-white/5"/><input type="number" min="0" step="0.001" value={weight} onChange={(event) => setWeight(event.target.value)} placeholder="Weight (kg)" aria-label="Weight (kg)" className="min-h-11 rounded-lg border px-3 text-sm dark:border-white/10 dark:bg-white/5"/><Input labelPlacement="outside" label="SEO title" value={seoTitle} onValueChange={setSeoTitle}/><Textarea label="SEO description" value={seoDescription} onValueChange={setSeoDescription}/></div>}</div>
            </div>

            <div id="product-field-images" className={formStep === 2 ? "" : "hidden md:block"}>
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-semibold text-gray-700 dark:text-slate-200">Product Images &amp; Gallery</span>
                <span className="text-[10px] text-gray-400 dark:text-slate-500">★ = Featured (shown on cards &amp; default)</span>
              </div>

              <label className="border-2 border-dashed border-gray-200 dark:border-white/10 rounded-2xl p-6 text-center hover:border-primary/50 transition-colors cursor-pointer flex flex-col items-center gap-2">
                <span className="text-2xl">🖼️</span>
                <span className="text-sm text-gray-500 dark:text-slate-400">
                  {uploading ? "Uploading..." : "Drop images here or click to upload (multiple allowed)"}
                </span>
                <input type="file" accept="image/*" multiple onChange={pickImages} hidden />
              </label>
              <label className="mt-2 flex min-h-11 items-center justify-center rounded-xl border px-3 text-xs font-semibold sm:hidden">Take photo<input type="file" accept="image/*" capture="environment" onChange={pickImages} className="sr-only" aria-label="Take a product photo" /></label>
              {uploading && <div role="status" className="mt-2 text-xs text-primary">Compressing and uploading… {uploadProgress}%</div>}

              <button type="button" onClick={openMediaPicker} className="mt-3 h-10 w-full rounded-xl border border-primary/20 bg-primary/5 px-4 text-sm font-semibold text-primary transition hover:bg-primary/10 sm:w-auto">
                {mediaPickerOpen ? "Hide image library" : "Choose from existing images"}
              </button>
              {mediaPickerOpen && (
                <div className="mt-3 rounded-xl border border-gray-200 p-3 dark:border-white/10">
                  <p className="mb-3 text-xs text-gray-500 dark:text-slate-400">Select an image to add it to this product gallery.</p>
                  {mediaPickerLoading ? <p className="py-6 text-center text-sm text-gray-500">Loading image library...</p> : mediaItems.length ? (
                    <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                      {mediaItems.map((image) => {
                        const selected = gallery.some((item) => item.url === image.url);
                        return <button key={image.url} type="button" onClick={() => addExistingImage(image)} disabled={selected} title={image.filename} className="relative aspect-square overflow-hidden rounded-lg border border-gray-200 disabled:opacity-50 dark:border-white/10">
                          <img src={image.url} alt={image.altText ?? image.filename} className="h-full w-full object-cover" />
                          {selected && <span className="absolute inset-x-0 bottom-0 bg-primary/90 px-1 py-0.5 text-[10px] font-semibold text-white">Added</span>}
                        </button>;
                      })}
                    </div>
                  ) : <p className="py-6 text-center text-sm text-gray-500">No existing images found. Upload one above first.</p>}
                </div>
              )}

              {gallery.length > 0 && (
                <div className="mt-4 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                  {gallery.map((img, index) => (
                    <div key={img.id || img.url + index} className={`relative rounded-xl border-2 overflow-hidden ${img.isFeatured ? "border-primary ring-2 ring-primary/30" : "border-gray-100 dark:border-white/8"}`}>
                      <div className="relative w-full aspect-square bg-gray-100 dark:bg-white/5">
                        <img src={img.preview || img.url} alt="" className="w-full h-full object-cover" />
                        {img.isFeatured && (
                          <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded-md bg-primary/90 text-white text-[9px] font-bold">FEATURED</span>
                        )}
                      </div>
                      <div className="p-1.5 bg-white dark:bg-[#151527] space-y-1">
                        <input
                          value={img.altText ?? ""}
                          onChange={(e) => updateMeta(index, { altText: e.target.value })}
                          placeholder="Alt text"
                          className="w-full text-[10px] bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-md px-1.5 py-1 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                        />
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-0.5">
                            <button type="button" onClick={() => setFeatured(index)} title="Set featured" className={`icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-xs ${img.isFeatured ? "text-amber" : "text-gray-300 dark:text-slate-600 hover:text-amber"}`}>
                              <FiStar size={14} />
                            </button>
                            <button type="button" onClick={() => moveImage(index, -1)} disabled={index === 0} className="icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-400 hover:text-gray-700 disabled:opacity-30" title="Move up">
                              <FiArrowUp size={13} />
                            </button>
                            <button type="button" onClick={() => moveImage(index, 1)} disabled={index === gallery.length - 1} className="icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-400 hover:text-gray-700 disabled:opacity-30" title="Move down">
                              <FiArrowDown size={13} />
                            </button>
                          </div>
                          <div className="flex items-center gap-1">
                            <button type="button" onClick={() => removeImage(index)} className="icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-300 dark:text-slate-600 hover:text-rose-500" title="Delete">
                              <FiTrash2 size={13} />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Product Type & Variations */}
            <div id="product-field-variations" className={formStep === 3 || formStep === 4 ? "" : "hidden md:block"}>
              {productErrors.variations && <p className="mb-2 text-xs text-rose-600">{productErrors.variations}</p>}
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm font-semibold text-gray-700 dark:text-slate-200">Product Type & Variations</span>
              </div>

              {/* Type + SKU */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setProductType("SIMPLE")}
                    className={`flex-1 text-xs flex items-center justify-center gap-1.5 px-3 min-h-11 rounded-xl border font-semibold transition-colors ${
                      productType === "SIMPLE"
                        ? "bg-primary/10 text-primary border-primary/30"
                        : "bg-gray-50 dark:bg-white/5 text-gray-500 dark:text-slate-400 border-gray-200 dark:border-white/10 hover:border-primary/30"
                    }`}
                  >
                    <FiTag size={13} /> Simple Product
                  </button>
                  <button
                    type="button"
                    onClick={() => setProductType("VARIABLE")}
                    className={`flex-1 text-xs flex items-center justify-center gap-1.5 px-3 min-h-11 rounded-xl border font-semibold transition-colors ${
                      productType === "VARIABLE"
                        ? "bg-primary/10 text-primary border-primary/30"
                        : "bg-gray-50 dark:bg-white/5 text-gray-500 dark:text-slate-400 border-gray-200 dark:border-white/10 hover:border-primary/30"
                    }`}
                  >
                    <FiLayers size={13} /> Variable Product
                  </button>
                </div>
                <input
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder="Product SKU (e.g. SHIRT-01) — basis for generated variation SKUs"
                  className={`${productType === "VARIABLE" ? "" : "hidden"} text-xs bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-xl px-3 h-9 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400`}
                />
              </div>

              {productType === "VARIABLE" && (
                <div className="space-y-4">
                  <div className="flex flex-col gap-3 rounded-xl border border-gray-100 p-3 dark:border-white/8 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="text-xs font-semibold text-gray-700 dark:text-slate-200">Use product price for every variation</p>
                      <p className="mt-1 text-[11px] text-gray-400 dark:text-slate-500">On: all variations follow Regular Price above. Off: set a separate price for each variation.</p>
                    </div>
                    <Switch
                      size="sm"
                      isSelected={sameVariationPrice}
                      onValueChange={(enabled) => {
                        setSameVariationPrice(enabled);
                        if (enabled) setVariations((current) => current.map((variation) => ({ ...variation, price: basePrice || "0" })));
                      }}
                    />
                  </div>
                  {/* Attributes */}
                  <div>
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-semibold text-gray-500 dark:text-slate-400">Product Attributes <span className="text-[10px] text-gray-400 dark:text-slate-500 font-normal">(Color, Size, Material...)</span></span>
                      <button
                        type="button"
                        onClick={addAttribute}
                        className="min-h-11 text-xs flex items-center gap-1 px-3 rounded-lg bg-primary/10 text-primary font-semibold hover:bg-primary/20 transition-colors"
                      >
                        <FiPlus size={13} /> Add Attribute
                      </button>
                    </div>

                    {attributes.length === 0 ? (
                      <p className="text-xs text-gray-400 dark:text-slate-500 border border-dashed border-gray-200 dark:border-white/10 rounded-xl p-3 text-center">
                        Add attributes like Color and Size, fill in their values, then press &quot;Generate Variations&quot;.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {attributes.map((attr, aIndex) => (
                          <div key={attr.id} className="border border-gray-100 dark:border-white/8 rounded-xl p-3 bg-white/40 dark:bg-transparent">
                            <div className="flex items-center gap-2 mb-2">
                              <input
                                value={attr.name}
                                onChange={(e) => updateAttributeName(aIndex, e.target.value)}
                                placeholder="Attribute name (e.g. Color)"
                                className="flex-1 text-xs bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                              />
                              <button type="button" onClick={() => removeAttribute(aIndex)} className="icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-300 dark:text-slate-600 hover:text-rose-500" title="Remove attribute">
                                <FiTrash2 size={13} />
                              </button>
                            </div>
                            <div className="space-y-1.5">
                              {attr.values.map((val, valIndex) => (
                                <div key={val.id} className="flex items-center gap-2">
                                  {val.colorSwatch ? (
                                    <span className="shrink-0 w-4 h-4 rounded-md border border-black/10 dark:border-white/20" style={{ background: val.colorSwatch }} title={val.colorSwatch} />
                                  ) : null}
                                  <input
                                    value={val.value}
                                    onChange={(e) => updateAttributeValue(aIndex, valIndex, { value: e.target.value })}
                                    placeholder="Value (e.g. Black)"
                                    className="flex-1 text-xs bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                                  />
                                  <input
                                    value={val.colorSwatch ?? ""}
                                    onChange={(e) => updateAttributeValue(aIndex, valIndex, { colorSwatch: e.target.value })}
                                    placeholder="#hex"
                                    className="w-20 text-xs bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                                    title="Hex color swatch (optional)"
                                  />
                                  <select
                                    value={val.image ?? ""}
                                    onChange={(e) => updateAttributeValue(aIndex, valIndex, { image: e.target.value || null })}
                                    className="text-xs bg-gray-50 dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2 py-1.5 outline-none text-gray-700 dark:text-slate-200 max-w-[130px]"
                                    title="Image for this value (shown to customers)"
                                  >
                                    <option value="">No image</option>
                                    {gallery.map((g, gi) => (
                                      <option key={gi} value={g.url}>{`Image ${gi + 1}${g.altText ? ` — ${g.altText}` : ""}`}</option>
                                    ))}
                                  </select>
                                  <button type="button" onClick={() => removeAttributeValue(aIndex, valIndex)} className="icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-300 dark:text-slate-600 hover:text-rose-500" title="Remove value">
                                    <FiTrash2 size={13} />
                                  </button>
                                </div>
                              ))}
                            </div>
                            <button type="button" onClick={() => addAttributeValue(aIndex)} className="mt-2 min-h-11 text-xs flex items-center gap-1 px-3 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:text-primary transition-colors">
                              <FiPlus size={12} /> Add value
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Generate */}
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={generateVariationsFromAttributes}
                      disabled={generating}
                      className="min-h-11 px-4 rounded-xl bg-gradient-to-r from-primary to-indigo-500 text-white text-xs font-semibold flex items-center gap-1.5 hover:shadow-lg hover:shadow-primary/30 transition-all disabled:opacity-50"
                    >
                      <FiShuffle size={13} className={generating ? "animate-spin" : ""} /> {generating ? "Generating..." : "Generate Variations"}
                    </button>
                    {variations.length > 0 && (
                      <span className="text-xs text-gray-400 dark:text-slate-500">
                        {variations.length} variation{variations.length > 1 ? "s" : ""} — edits below are saved with the product
                      </span>
                    )}
                  </div>

                  {/* Variations grid */}
                  {variations.length > 0 && (
                    <div>
                      {/* Bulk toolbar */}
                      <div className="flex flex-wrap items-center gap-2 mb-2">
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={selectedVars.size === variations.length && variations.length > 0}
                            onChange={(e) => toggleSelectAllVars(e.target.checked)}
                            className="accent-primary"
                          />
                          <span className="text-xs text-gray-500 dark:text-slate-400">{selectedVars.size ? `${selectedVars.size} selected` : "Select all"}</span>
                        </label>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              const price = window.prompt("Set price (BDT) for selected variations");
                              if (price !== null) bulkApply("setPrice", Number(price));
                            }}
                            className="text-[11px] px-2.5 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-600 dark:text-slate-300 font-semibold hover:bg-gray-200 dark:hover:bg-white/10 transition-colors"
                          >
                            Set price
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const sale = window.prompt("Set sale price (BDT) for selected variations (blank to clear)");
                              if (sale !== null) bulkApply("setSalePrice", sale ? Number(sale) : undefined);
                            }}
                            className="text-[11px] px-2.5 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-600 dark:text-slate-300 font-semibold hover:bg-gray-200 dark:hover:bg-white/10 transition-colors"
                          >
                            Set sale
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const stock = window.prompt("Set stock qty for selected variations");
                              if (stock !== null) bulkApply("setStock", Number(stock));
                            }}
                            className="text-[11px] px-2.5 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-600 dark:text-slate-300 font-semibold hover:bg-gray-200 dark:hover:bg-white/10 transition-colors"
                          >
                            Set stock
                          </button>
                          <button
                            type="button"
                            onClick={() => bulkApply("enable")}
                            className="text-[11px] px-2.5 h-7 rounded-lg bg-emerald-100/70 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-semibold hover:bg-emerald-100 dark:hover:bg-emerald-500/20 transition-colors"
                          >
                            Enable
                          </button>
                          <button
                            type="button"
                            onClick={() => bulkApply("disable")}
                            className="text-[11px] px-2.5 h-7 rounded-lg bg-amber-100/70 dark:bg-amber-500/10 text-amber-600 dark:text-amber-400 font-semibold hover:bg-amber-100 dark:hover:bg-amber-500/20 transition-colors"
                          >
                            Disable
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!selectedVars.size) return toast.error("Select at least one variation first");
                              if (!window.confirm(`Delete ${selectedVars.size} selected variation${selectedVars.size > 1 ? "s" : ""}?`)) return;
                              bulkApply("delete");
                              toast.success("Variations deleted");
                            }}
                            className="text-[11px] px-2.5 h-7 rounded-lg bg-rose-100/70 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400 font-semibold hover:bg-rose-100 dark:hover:bg-rose-500/20 transition-colors"
                          >
                            Delete
                          </button>
                        </div>
                      </div>

                      <div className="border border-gray-100 dark:border-white/8 rounded-xl overflow-hidden">
                        {variations.map((v, vi) => {
                          const expanded = expandedVar === v.id;
                          return (
                            <div key={v.id} className={vi > 0 ? "border-t border-gray-100 dark:border-white/8" : ""}>
                              <div className={`flex items-center gap-2 px-3 py-2 ${expanded ? "bg-primary/5 dark:bg-primary/10" : "hover:bg-gray-50 dark:hover:bg-white/5"} transition-colors`}>
                                <input
                                  type="checkbox"
                                  checked={selectedVars.has(v.id)}
                                  onChange={() => toggleSelectVar(v.id)}
                                  className="accent-primary"
                                />
                                <button type="button" onClick={() => setExpandedVar(expanded ? null : v.id)} className="shrink-0 icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-400 hover:text-primary transition-colors" title="Expand edit">
                                  <FiChevronDown size={14} className={`transition-transform ${expanded ? "rotate-180" : ""}`} />
                                </button>
                                <div className="flex-1 min-w-0">
                                  <div className="flex items-center gap-1.5 flex-wrap">
                                    <span className="text-xs font-semibold text-gray-700 dark:text-slate-200 truncate">{v.name || "Variation"}</span>
                                    {v.attributes
                                      .map((a) => {
                                        const attr = attributes.find((x) => x.id === a.attributeId);
                                        const val = attr?.values.find((x) => x.id === a.valueId);
                                        return val ? `${attr?.name ?? "?"}: ${val.value}` : null;
                                      })
                                      .filter(Boolean)
                                      .map((chip, i) => (
                                        <span key={i} className="text-[10px] px-1.5 py-0.5 rounded-md bg-gray-100 dark:bg-white/10 text-gray-500 dark:text-slate-400">{chip}</span>
                                      ))}
                                  </div>
                                  <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                                    <span className="text-[10px] text-gray-400 dark:text-slate-500">{v.sku || "— SKU —"}</span>
                                    <span className="text-[10px] font-semibold text-gray-600 dark:text-slate-300">৳ {Number(v.price ?? 0).toLocaleString("en-BD")}</span>
                                    {v.salePrice ? (
                                      <span className="text-[10px] text-rose-500 line-through">৳ {Number(v.salePrice).toLocaleString("en-BD")}</span>
                                    ) : null}
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${Number(v.stock) > 0 ? "bg-emerald-100/70 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-rose-100/70 dark:bg-rose-500/10 text-rose-600 dark:text-rose-400"}`}>
                                      {Number(v.stock) > 0 ? v.manageStock ? `${v.stock} in stock` : "Unlimited stock" : "Out of stock"}
                                    </span>
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded-md font-semibold ${v.status === "active" ? "bg-emerald-100/70 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400" : "bg-amber-100/70 dark:bg-amber-500/10 text-amber-600 dark:text-amber-400"}`}>
                                      {v.status}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setDefaultVariationId(v.id);
                                        updateVariation(v.id, { isDefault: true });
                                        setVariations((cur) => cur.map((x) => ({ ...x, isDefault: x.id === v.id })));
                                        toast.success("Default variation set");
                                      }}
                                      className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md transition-colors ${v.isDefault || defaultVariationId === v.id ? "bg-indigo-100/70 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-400" : "bg-gray-100 dark:bg-white/10 text-gray-400 dark:text-slate-500 hover:text-indigo-500"}`}
                                      title="Set as default (pre-selected on product page)"
                                    >
                                      {v.isDefault || defaultVariationId === v.id ? "★ Default" : "☆ Set default"}
                                    </button>
                                  </div>
                                </div>
                                <div className="flex items-center gap-0.5 shrink-0">
                                  <button type="button" onClick={() => duplicateVariation(v.id)} className="icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-400 hover:text-primary transition-colors" title="Duplicate variation">
                                    <FiCopy size={13} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (!window.confirm(`Delete variation "${v.name || "(unnamed)"}"?`)) return;
                                      removeVariation(v.id);
                                      toast.success("Variation deleted");
                                    }}
                                    className="icon-square-btn w-6 h-6 rounded-md flex items-center justify-center text-gray-400 hover:text-rose-500 transition-colors"
                                    title="Delete variation"
                                  >
                                    <FiTrash2 size={13} />
                                  </button>
                                </div>
                              </div>

                              {expanded && (
                                <div className="px-4 py-3 bg-gray-50/70 dark:bg-white/2 border-t border-gray-100 dark:border-white/8 space-y-2.5">
                                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                                    <div className="sm:col-span-3">
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Variation name</label>
                                      <input
                                        value={v.name}
                                        onChange={(e) => updateVariation(v.id, { name: e.target.value })}
                                        placeholder="e.g. Black / M"
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">SKU (unique)</label>
                                      <input
                                        value={v.sku ?? ""}
                                        onChange={(e) => updateVariation(v.id, { sku: e.target.value })}
                                        placeholder="Auto if blank"
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Price (BDT)</label>
                                      <input
                                        value={v.price}
                                        onChange={(e) => updateVariation(v.id, { price: e.target.value })}
                                        placeholder={sameVariationPrice ? "Uses product price" : "0"}
                                        disabled={sameVariationPrice}
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400 disabled:opacity-60"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Sale price (BDT — blank = none)</label>
                                      <input
                                        value={v.salePrice ?? ""}
                                        onChange={(e) => updateVariation(v.id, { salePrice: e.target.value ? e.target.value : null })}
                                        placeholder="Optional"
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Weight (kg)</label>
                                      <input
                                        value={v.weight ?? ""}
                                        onChange={(e) => updateVariation(v.id, { weight: e.target.value })}
                                        placeholder="Optional"
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                                      />
                                    </div>
                                    <div>
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Status</label>
                                      <select
                                        value={v.status}
                                        onChange={(e) => updateVariation(v.id, { status: e.target.value as "active" | "disabled" })}
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200"
                                      >
                                        <option value="active">Active</option>
                                        <option value="disabled">Disabled</option>
                                      </select>
                                    </div>
                                  </div>
                                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 p-3 dark:border-white/10">
                                    <div className="min-w-0">
                                      <label className="flex items-center gap-1.5 cursor-pointer text-xs font-semibold text-gray-700 dark:text-slate-200">
                                        <input
                                          type="checkbox"
                                          checked={v.manageStock}
                                          onChange={(e) => updateVariation(v.id, { manageStock: e.target.checked, ...(!e.target.checked ? { stock: Math.max(1, v.stock) } : {}) })}
                                          className="accent-primary"
                                        />
                                        Track stock quantity
                                      </label>
                                      <p className="mt-1 text-[10px] text-gray-400 dark:text-slate-500">{v.manageStock ? "Orders reduce this variation's stock." : "Off = unlimited stock while available."}</p>
                                    </div>
                                    {v.manageStock ? (
                                      <div className="w-full sm:w-32">
                                        <label className="mb-1 block text-[10px] text-gray-400 dark:text-slate-500">Quantity</label>
                                        <input type="number" min={0} value={v.stock} onChange={(e) => updateVariation(v.id, { stock: Number(e.target.value) })} className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200" />
                                      </div>
                                    ) : (
                                      <label className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-300">
                                        <input type="checkbox" checked={v.stock > 0} onChange={(e) => updateVariation(v.id, { stock: e.target.checked ? 1 : 0 })} className="accent-primary" />
                                        Available for orders
                                      </label>
                                    )}
                                  </div>
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                    <div>
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Variation image</label>
                                      <select
                                        value={v.image ?? ""}
                                        onChange={(e) => updateVariation(v.id, { image: e.target.value || null })}
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200"
                                      >
                                        <option value="">Product image</option>
                                        {gallery.map((g, gi) => (
                                          <option key={gi} value={g.url}>{`Image ${gi + 1}${g.altText ? ` — ${g.altText}` : ""}`}</option>
                                        ))}
                                      </select>
                                    </div>
                                    <div>
                                      <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Variation gallery (extra)</label>
                                      <select
                                        value=""
                                        onChange={(e) => {
                                          const url = e.target.value;
                                          if (!url) return;
                                          const current = v.gallery ?? [];
                                          if (!current.includes(url)) updateVariation(v.id, { gallery: [...current, url] });
                                          e.target.value = "";
                                        }}
                                        className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200"
                                      >
                                        <option value="">Add gallery image...</option>
                                        {gallery.map((g, gi) => (
                                          <option key={gi} value={g.url}>{`Image ${gi + 1}${g.altText ? ` — ${g.altText}` : ""}`}</option>
                                        ))}
                                      </select>
                                      {v.gallery && v.gallery.length > 0 && (
                                        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                                          {v.gallery.map((url, gi) => (
                                            <span key={gi} className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-md bg-gray-100 dark:bg-white/10 text-gray-500 dark:text-slate-400">
                                              <img src={url} alt="" className="w-4 h-4 rounded object-cover" />
                                              {gi + 1}
                                              <button type="button" onClick={() => updateVariation(v.id, { gallery: v.gallery!.filter((_, i) => i !== gi) })} className="text-gray-400 hover:text-rose-500">
                                                <FiX size={10} />
                                              </button>
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                  <div>
                                    <label className="text-[10px] text-gray-400 dark:text-slate-500 mb-1 block">Variation description</label>
                                    <input
                                      value={v.description ?? ""}
                                      onChange={(e) => updateVariation(v.id, { description: e.target.value })}
                                      placeholder="Optional variation-specific details"
                                      className="w-full text-xs bg-white dark:bg-white/5 border border-gray-200 dark:border-white/10 rounded-lg px-2.5 py-1.5 outline-none text-gray-700 dark:text-slate-200 placeholder-gray-400"
                                    />
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {variations.length === 0 && (
                    <p className="text-xs text-gray-400 dark:text-slate-500 border border-dashed border-gray-200 dark:border-white/10 rounded-xl p-3 text-center">
                      <FiBox size={14} className="inline mb-0.5 mr-1" />
                      No variations yet — add attributes above and tap &quot;Generate Variations&quot;.
                    </p>
                  )}
                </div>
              )}
            </div>

            {formStep === 6 && <div className="rounded-2xl border border-primary/20 bg-primary/5 p-4 md:mt-4"><h3 className="font-bold">Review product</h3><p className="mt-2 text-sm"><b>{productName || "Untitled product"}</b> - {categories.filter((category) => selectedCategoryIds.includes(category.id)).map((category) => category.name).join(", ") || "No category"}</p><p className="text-sm">৳ {basePrice || "0"}{productType === "VARIABLE" ? ` - ${variations.length} variations` : ` - stock ${manageStockQty ? "tracked" : "unlimited"}`}</p><p className="text-xs text-gray-500">{gallery.length} image(s) - {productType === "VARIABLE" ? "Variable" : "Simple"}</p></div>}
            <div className="product-form-actions sticky bottom-0 flex flex-wrap items-center gap-2 border-t border-gray-100 bg-white/95 py-3 backdrop-blur dark:border-white/8 dark:bg-[#11111a]/95 md:static md:bg-transparent">
              {formStep > 1 && <button type="button" onClick={() => setFormStep((step) => step - 1)} className="min-h-11 rounded-xl border px-4 text-sm">Back</button>}
              {formStep < 6 && <button type="button" onClick={() => setFormStep((step) => step === 3 && productType === "SIMPLE" ? 5 : step === 5 ? 6 : Math.min(6, step + 1))} className="min-h-11 rounded-xl bg-primary px-5 text-sm font-bold text-white md:hidden">{formStep === 5 ? "Review" : "Continue"}</button>}
              <div className="hidden items-center gap-2 md:flex"><button type="submit" value="draft" className="min-h-11 rounded-xl border border-primary px-4 text-sm font-semibold text-primary">Save as Draft</button><button type="submit" value="publish" className="min-h-11 rounded-xl bg-gradient-to-r from-primary to-indigo-500 px-5 text-sm font-bold text-white">{editingProduct ? "Save Changes" : "Publish Product"}</button></div>
              {formStep === 6 && <div className="flex items-center gap-2 md:hidden"><button type="submit" value="draft" className="min-h-11 rounded-xl border border-primary px-4 text-sm font-semibold text-primary">Save as Draft</button><button type="submit" value="publish" className="min-h-11 rounded-xl bg-gradient-to-r from-primary to-indigo-500 px-5 text-sm font-bold text-white">{editingProduct ? "Save Changes" : "Publish Product"}</button></div>}
              <button type="button" onClick={leaveProductForm} className="min-h-11 rounded-xl border px-4 text-sm">Cancel</button>
            </div>
          </div>
          </form>
        </div>
      ) : showArchivedProducts ? (
        <section className="rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/8 dark:bg-white/4"><h3 className="mb-3 font-bold">Archived products</h3>{archivedProducts.length ? <div className="divide-y divide-gray-100 dark:divide-white/8">{archivedProducts.map((item) => <div key={item.id} className="flex min-h-14 items-center justify-between gap-3 py-2"><span className="min-w-0 truncate text-sm">{item.name}<small className="block text-xs text-gray-500">Archived {new Date(item.deletedAt).toLocaleString()}</small></span><Button size="sm" variant="flat" className="min-h-11" onPress={() => restoreProduct(item.id)}>Restore</Button></div>)}</div> : <p className="text-sm text-gray-500">No archived products.</p>}</section>
      ) : (
        <div className="space-y-3 md:hidden" aria-label="Product cards">
          {!filtered.length && <div className="rounded-2xl border border-dashed p-8 text-center text-sm text-gray-500">No products match these filters.</div>}
          {filtered.map((product) => <article key={product.id} className="min-w-0 rounded-2xl border border-gray-100 bg-white p-3 shadow-sm dark:border-white/8 dark:bg-white/4">
            <div className="flex items-center gap-3"><img src={product.images[0] || "/product-placeholder.svg"} alt="" className="h-16 w-16 shrink-0 rounded-xl object-cover"/><div className="min-w-0 flex-1"><h3 className="truncate font-semibold">{product.name}</h3><p className="truncate text-xs text-gray-500">{product.category?.name ?? "No category"}</p><div className="mt-1 flex flex-wrap gap-1"><span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${product.isActive ? "bg-emerald/10 text-emerald" : "bg-gray-100 text-gray-500"}`}>{product.isActive ? "Published" : "Draft / Inactive"}</span>{product.manageStock !== false && product.stock <= lowStockThreshold && product.stock > 0 && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">Low stock</span>}{product.stock <= 0 && <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">Out of stock</span>}</div></div></div>
            <form className="mt-3 grid grid-cols-3 gap-2" onSubmit={(event) => { event.preventDefault(); const values = new FormData(event.currentTarget); const price = Number(values.get("price")); const saleRaw = String(values.get("salePrice") ?? ""); const stock = Number(values.get("stock")); if (!Number.isFinite(price) || price < 0 || !Number.isInteger(stock) || stock < 0) return toast.error("Enter a valid price and non-negative whole stock quantity"); void quickSave(product, { price, salePrice: saleRaw ? Number(saleRaw) : null, stock, isActive: values.get("isActive") === "on" }); }}>
              <label className="text-[10px] text-gray-500">Price<input name="price" type="number" min="0" step="0.01" defaultValue={product.price} aria-label={`${product.name} price`} className="mt-1 min-h-11 w-full rounded-lg border px-2 text-sm dark:border-white/10 dark:bg-white/5"/></label>
              <label className="text-[10px] text-gray-500">Sale price<input name="salePrice" type="number" min="0" step="0.01" defaultValue={product.salePrice ?? ""} aria-label={`${product.name} sale price`} className="mt-1 min-h-11 w-full rounded-lg border px-2 text-sm dark:border-white/10 dark:bg-white/5"/></label>
              <label className="text-[10px] text-gray-500">Stock<input name="stock" type="number" min="0" step="1" defaultValue={product.stock} aria-label={`${product.name} stock`} className="mt-1 min-h-11 w-full rounded-lg border px-2 text-sm dark:border-white/10 dark:bg-white/5"/></label>
              <label className="col-span-3 flex min-h-11 items-center gap-2 text-sm"><input name="isActive" type="checkbox" defaultChecked={product.isActive} className="h-5 w-5"/>Published / active</label>
              <button type="submit" disabled={quickSaving === product.id} className="col-span-3 min-h-11 rounded-xl bg-primary text-sm font-bold text-white disabled:opacity-60">{quickSaving === product.id ? "Saving…" : "Save quick edit"}</button>
            </form>
            <div className="mt-2 grid grid-cols-3 gap-2"><button type="button" onClick={() => startEdit(product)} className="min-h-11 rounded-lg border text-xs font-semibold">Edit</button><button type="button" onClick={() => startEdit(product, true)} className="min-h-11 rounded-lg border text-xs font-semibold">Duplicate</button><Link href={productUrl(product.slug, product.name, product.id)} target="_blank" rel="noopener noreferrer" className="grid min-h-11 place-items-center rounded-lg border text-xs font-semibold">View</Link></div>
          </article>)}
        </div>
      )}
      {!creating && !showArchivedProducts && <div className="hidden overflow-hidden rounded-2xl border border-gray-100 bg-white dark:border-white/6 dark:bg-white/4 md:block">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-white/3">
                <tr className="border-b border-gray-100 dark:border-white/8">
                  {[ "Product", "Category", "Price", "Stock", "Status", "Actions"].map((h) => (
                    <th key={h} className="py-3 px-4 text-left text-xs font-semibold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-white/4">
                {filtered.map((p) => (
                  <tr key={p.id} className="hover:bg-gray-50 dark:hover:bg-white/3 transition-colors">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2">
                        <img src={p.images[0] || "https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=100&q=80"} alt="" className="w-8 h-8 rounded-lg object-cover" />
                        <div>
                          <p className="font-medium text-gray-900 dark:text-white text-xs max-w-[220px] truncate">{p.name}</p>
                          <p className="text-xs text-gray-400 dark:text-slate-500 font-mono italic">{p.slug}</p>
                          {p.manageStock !== false && p.stock > 0 && p.stock <= lowStockThreshold && <span className="mt-1 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">Low stock</span>}
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-4 text-xs text-gray-600 dark:text-slate-400">{p.category?.name ?? "—"}</td>
                    <td className="py-3 px-4 font-bold text-xs text-gray-900 dark:text-white">{money(p.salePrice ?? p.price)}</td>
                    <td className="py-3 px-4">
                      {p.manageStock === false ? (
                        <span className={`font-mono text-xs font-bold ${p.stock <= 0 ? "text-rose-500" : "text-emerald"}`}>{p.stock <= 0 ? "Out" : "In"}</span>
                      ) : (
                        <span className={`font-mono text-xs font-bold ${p.stock === 0 ? "text-rose-500" : p.stock < 20 ? "text-amber" : "text-emerald"}`}>{p.stock}</span>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <span
                        onClick={() => toggleActive(p)}
                        className={`cursor-pointer px-2 py-0.5 rounded-full text-[10px] font-bold ${p.isActive ? "bg-emerald/10 text-emerald" : "bg-gray-100 dark:bg-white/8 text-gray-500 dark:text-slate-400"}`}
                      >
                        {p.isActive ? "Active" : "Hidden"}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right">
                      <div className="flex items-center gap-1 justify-end">
                        <button
                          onClick={() => startEdit(p)}
                          className="icon-square-btn w-7 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-primary/10 hover:text-primary transition-colors flex items-center justify-center text-xs"
                          title="Edit product"
                        >
                          <FiEdit2 size={14} />
                        </button>
                        <button type="button" onClick={() => startEdit(p, true)} className="icon-square-btn flex h-7 w-7 items-center justify-center rounded-lg bg-gray-100 text-gray-500 transition-colors hover:bg-primary/10 hover:text-primary dark:bg-white/5 dark:text-slate-400" title="Duplicate product" aria-label={`Duplicate ${p.name}`}><FiCopy size={14}/></button>
                        <Link
                          href={productUrl(p.slug, p.name, p.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="icon-square-btn w-7 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-primary/10 hover:text-primary transition-colors flex items-center justify-center text-xs"
                          title="View product page"
                          aria-label={`View ${p.name} product page`}
                        >
                          <FiExternalLink size={14} />
                        </Link>
                        <button
                          onClick={() => deleteProduct(p)}
                          className="icon-square-btn w-7 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-rose-100 dark:hover:bg-rose-500/10 hover:text-rose-500 transition-colors flex items-center justify-center text-xs"
                        >
                          <FiTrash2 size={14} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!filtered.length && (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-sm text-gray-400 dark:text-slate-500">
                      No products found.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>}
        {!creating && !showArchivedProducts && productsHasMore && <button type="button" disabled={productsLoadingMore} onClick={async () => { setProductsLoadingMore(true); await load(productsPage + 1, true); setProductsLoadingMore(false); }} className="min-h-11 w-full rounded-xl border border-gray-200 bg-white text-sm font-semibold text-gray-700 dark:border-white/10 dark:bg-white/5 dark:text-white">{productsLoadingMore ? "Loading…" : "Load more products"}</button>}
    </div>
  );
}

/* ==================== CATEGORIES ==================== */
type CategoryDisplay = {
  maxCategories?: number;
  selectionMode?: "automatic" | "manual";
  categoryIds?: string[];
  mode?: "grid" | "carousel" | "loop";
  auto?: boolean;
  loop?: boolean;
  seconds?: number;
  pagination?: boolean;
  perView?: { mobile: number; tablet: number; desktop: number };
  eyebrow?: string;
  title?: string;
  accent?: string;
  countLabel?: string;
};

function AdminCategories({ token, config, save, saving }: { token: string; config: Config; save: (payload: object) => Promise<void>; saving: boolean }) {
  const [categories, setCategories] = useState<Category[]>([]);
  const [creating, setCreating] = useState(false);
  const [parentId, setParentId] = useState<string>("");
  const [editingId, setEditingId] = useState<string | null>(null);

  const load = () => {
    api("/api/admin/categories", token)
      .then((r) => r.json())
      .then((res) => Array.isArray(res) && setCategories(res))
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, [token]);

  async function createCategory(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const name = String(f.get("name")).trim();
    if (name.length < 2) return toast.error("Category name must be at least 2 characters");
    const slugRaw = String(f.get("slug") || "").trim();
    const slug = slugRaw || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || `category-${Date.now()}`;
    try {
      const res = await api("/api/admin/categories", token, {
        method: "POST",
        body: JSON.stringify({
          name,
          slug,
          parentId: parentId || undefined,
          image: newCategoryImage,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      toast.success(parentId ? "Sub-category created!" : "Category created!");
      setCreating(false);
      setParentId("");
      setNewCategoryImage(null);
      setCategoryMediaPickerId(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create category");
    }
  }

  async function saveCategory(id: string) {
    const cat = categories.find((c) => c.id === id);
    if (!cat) return;
    const nameRef = document.getElementById(`cat-name-${id}`) as HTMLInputElement | null;
    const slugRef = document.getElementById(`cat-slug-${id}`) as HTMLInputElement | null;
    const name = (nameRef?.value ?? cat.name).trim();
    if (name.length < 2) return toast.error("Category name must be at least 2 characters");
    const slugRaw = (slugRef?.value ?? cat.slug).trim();
    const slug = slugRaw.replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || cat.slug;
    try {
      const res = await api(`/api/admin/categories/${id}`, token, {
        method: "PATCH",
        body: JSON.stringify({ name, slug }),
      });
      if (!res.ok) throw new Error("Update failed");
      toast.success("Category updated");
      setEditingId(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function promoteSubCategory(category: Category) {
    try {
      const res = await api(`/api/admin/categories/${category.id}`, token, {
        method: "PATCH",
        body: JSON.stringify({ parentId: null }),
      });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Could not make this a main category");
      toast.success(`${category.name} is now a main category`);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update category");
    }
  }

  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [categoryMediaPickerId, setCategoryMediaPickerId] = useState<string | null>(null);
  const [categoryMediaItems, setCategoryMediaItems] = useState<{ url: string; filename: string; altText?: string | null }[]>([]);
  const [categoryMediaLoading, setCategoryMediaLoading] = useState(false);
  const [newCategoryImage, setNewCategoryImage] = useState<string | null>(null);

  async function toggleCategoryMediaPicker(categoryId: string) {
    if (categoryMediaPickerId === categoryId) {
      setCategoryMediaPickerId(null);
      return;
    }
    setCategoryMediaPickerId(categoryId);
    if (categoryMediaItems.length) return;
    setCategoryMediaLoading(true);
    try {
      const response = await api("/api/admin/media", token);
      const result = await response.json();
      const items = Array.isArray(result) ? result : result?.items;
      if (!response.ok || !Array.isArray(items)) throw new Error(result?.error ?? "Could not load image library");
      setCategoryMediaItems(items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load image library");
      setCategoryMediaPickerId(null);
    } finally {
      setCategoryMediaLoading(false);
    }
  }

  async function selectCategoryImage(categoryId: string, imageUrl: string) {
    if (categoryId === "new") {
      setNewCategoryImage(imageUrl);
      setCategoryMediaPickerId(null);
      return;
    }
    try {
      const response = await api(`/api/admin/categories/${categoryId}`, token, {
        method: "PATCH",
        body: JSON.stringify({ image: imageUrl }),
      });
      if (!response.ok) throw new Error("Could not save the selected image");
      toast.success("Category image updated");
      setCategoryMediaPickerId(null);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the selected image");
    }
  }

  async function uploadNewCategoryImage(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const form = new FormData();
      form.append("image", file);
      const response = await fetch(apiUrl + "/api/admin/upload", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "Upload failed");
      setNewCategoryImage(data.url);
      toast.success("Image ready for the new category");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      event.target.value = "";
    }
  }

  async function uploadCategoryImage(id: string, event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploadingId(id);
    try {
      const form = new FormData();
      form.append("image", file);
      const response = await fetch(apiUrl + "/api/admin/upload", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      const res = await api(`/api/admin/categories/${id}`, token, {
        method: "PATCH",
        body: JSON.stringify({ image: data.url }),
      });
      if (!res.ok) throw new Error("Could not save image");
      toast.success("Category image updated");
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadingId(null);
      event.target.value = "";
    }
  }

  async function removeCategoryImage(id: string) {
    const res = await api(`/api/admin/categories/${id}`, token, {
      method: "PATCH",
      body: JSON.stringify({ image: null }),
    });
    if (res.ok) {
      toast.success("Category image removed");
      load();
    } else toast.error("Could not remove image");
  }

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; productCount: number; categoryIds: string[] } | null>(null);
  const [moveTo, setMoveTo] = useState<string>("");

  async function doDelete(id: string, moveToCategoryId?: string) {
    const res = await api(`/api/admin/categories/${id}`, token, {
      method: "DELETE",
      body: JSON.stringify({ moveToCategoryId: moveToCategoryId ?? "" }),
    });
    if (res.ok) {
      toast.success(moveToCategoryId ? "Category deleted - products moved" : "Category deleted");
      load();
    } else {
      const data = await res.json().catch(() => ({}));
      toast.error(data.error ?? "Delete failed");
    }
  }

  async function deleteCategory(id: string) {
    const cat = categories.find((c) => c.id === id);
    if (!cat) return;
    const categoryIds = [id];
    for (let index = 0; index < categoryIds.length; index++) {
      categoryIds.push(...categories.filter((item) => item.parentId === categoryIds[index]).map((item) => item.id));
    }
    const productCount = categories.filter((item) => categoryIds.includes(item.id)).reduce((sum, item) => sum + (item._count?.products ?? 0), 0);
    setMoveTo("");
    setDeleteTarget({ id, name: cat.name, productCount, categoryIds });
  }

  async function confirmMoveDelete() {
    if (!deleteTarget) return;
    if (deleteTarget.productCount > 0 && !moveTo) return toast.error("Select a category to move the products into");
    await doDelete(deleteTarget.id, moveTo || undefined);
    setDeleteTarget(null);
  }
  const subCategories = (parentId: string) => categories.filter((c) => c.parentId === parentId);

  return (
    <div className="space-y-5 max-w-3xl">
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5 sm:p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white">Homepage category display</h3>
        <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">
          Configure the home page &quot;Shop by Category&quot; display in{" "}
          <span className="font-semibold text-primary">Homepage Settings</span>.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display font-bold text-gray-900 dark:text-white">
          Categories & Sub-categories ({categories.filter((c) => !c.parentId).length} parents)
        </h3>
        <button
          onClick={() => {
            if (creating) {
              setNewCategoryImage(null);
              setCategoryMediaPickerId(null);
            }
            setCreating(!creating);
          }}
          className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all"
        >
          {creating ? (
            <>
              <FiX /> Cancel
            </>
          ) : (
            <>
              <FiPlus /> New Category
            </>
          )}
        </button>
      </div>

      {creating && (
        <form onSubmit={createCategory} className="p-5 bg-gray-50 dark:bg-white/4 rounded-xl border border-gray-200 dark:border-white/8 space-y-4">
          <Input labelPlacement="outside" label="Category Name" name="name" isRequired placeholder="e.g. T-Shirts, Men's Wear, Shoes..." />
          <Input labelPlacement="outside" label="Slug (Optional — auto-generated if empty)" name="slug" placeholder="e.g. t-shirts" />
          <Select label="Parent Category (Optional)" aria-label="Parent category" selectedKeys={parentId ? [parentId] : []} onChange={(e) => setParentId(e.target.value)}>
            <>
              <SelectItem key="none" textValue="none">
                — Top-level category (no parent) —
              </SelectItem>
              {(categories.filter((c) => !c.parentId) ?? []).map((c) => (
                <SelectItem key={c.id}>{c.name}</SelectItem>
              ))}
            </>
          </Select>
          <div className="space-y-3">
            <p className="text-sm font-semibold text-gray-700 dark:text-slate-200">Category image <span className="font-normal text-gray-400">(optional)</span></p>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-lg bg-primary/10 px-3 text-xs font-bold text-primary transition-colors hover:bg-primary/20">
                <FiUpload /> Upload new image
                <input type="file" accept="image/*" className="hidden" onChange={uploadNewCategoryImage} />
              </label>
              <button type="button" onClick={() => toggleCategoryMediaPicker("new")} className="inline-flex h-9 items-center gap-2 rounded-lg border border-primary/20 bg-white px-3 text-xs font-bold text-primary transition-colors hover:bg-primary/5 dark:bg-white/5">
                <FiImage /> Choose existing image
              </button>
              {newCategoryImage && <img src={newCategoryImage} alt="Selected category image" className="h-10 w-10 rounded-lg border border-gray-200 object-cover dark:border-white/10" />}
            </div>
            {categoryMediaPickerId === "new" && (
              <div className="rounded-xl border border-gray-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
                <p className="mb-3 text-xs text-gray-500 dark:text-slate-400">Choose an image from the media library.</p>
                {categoryMediaLoading ? <p className="py-5 text-center text-sm text-gray-500">Loading images...</p> : categoryMediaItems.length ? (
                  <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                    {categoryMediaItems.map((image) => (
                      <button key={image.url} type="button" onClick={() => selectCategoryImage("new", image.url)} title={image.filename} aria-label={`Use ${image.filename} for this category`} className="relative aspect-square overflow-hidden rounded-lg border border-gray-200 dark:border-white/10">
                        <img src={image.url} alt={image.altText ?? image.filename} className="h-full w-full object-cover" />
                      </button>
                    ))}
                  </div>
                ) : <p className="py-5 text-center text-sm text-gray-500">No images available yet. Upload one above first.</p>}
              </div>
            )}
          </div>
          <button type="submit" className="h-10 px-5 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors">
            {parentId ? "Create Sub-category" : "Create Category"}
          </button>
        </form>
      )}

      {!categories.length ? (
        <p className="text-sm text-gray-400 dark:text-slate-500">No categories yet. Create your first category above.</p>
      ) : (
        <div className="space-y-4">
          {categories.filter((c) => !c.parentId).map((cat) => {
            const subs = subCategories(cat.id);
            return (
              <div key={cat.id} className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 overflow-hidden">
                <div className="flex items-start gap-3 px-5 py-4">
                  <span className="relative w-12 h-12 shrink-0 overflow-hidden rounded-xl bg-gradient-to-br from-primary to-cyan flex items-center justify-center text-white text-xs font-bold">
                    {cat.image ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={cat.image} alt={cat.name} className="h-full w-full object-cover" />
                    ) : (
                      (cat.name[0]?.toUpperCase() ?? "C")
                    )}
                  </span>
                  <div className="flex-1 min-w-0">
                    {editingId === cat.id ? (
                      <div className="space-y-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            id={`cat-name-${cat.id}`}
                            defaultValue={cat.name}
                            className="w-full max-w-56 h-9 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-white/5 px-3 text-sm text-gray-900 dark:text-white outline-none focus:border-primary"
                            placeholder="Category name"
                          />
                          <input
                            id={`cat-slug-${cat.id}`}
                            defaultValue={cat.slug}
                            className="w-full max-w-40 h-9 rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-white/5 px-3 text-sm text-gray-900 dark:text-white outline-none focus:border-primary"
                            placeholder="slug"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-2 px-3 h-8 rounded-lg bg-primary/10 text-primary text-xs font-bold cursor-pointer hover:bg-primary/20 transition-colors">
                            {uploadingId === cat.id ? <FiUpload className="animate-pulse" /> : <FiImage />}
                            {cat.image ? "Change image" : "Upload image"}
                            <input type="file" accept="image/*" className="hidden" onChange={(e) => uploadCategoryImage(cat.id, e)} disabled={uploadingId === cat.id} />
                          </label>
                          <button
                            type="button"
                            onClick={() => toggleCategoryMediaPicker(cat.id)}
                            className="flex h-8 items-center gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 text-xs font-bold text-primary transition-colors hover:bg-primary/10"
                          >
                            <FiImage /> {categoryMediaPickerId === cat.id ? "Hide image library" : "Choose existing image"}
                          </button>
                          {cat.image && (
                            <button
                              type="button"
                              onClick={() => removeCategoryImage(cat.id)}
                              className="px-3 h-8 rounded-lg bg-rose-50 text-rose-500 text-xs font-bold hover:bg-rose-100 transition-colors"
                            >
                              Remove image
                            </button>
                          )}
                          <button
                            onClick={() => saveCategory(cat.id)}
                            className="px-4 h-8 rounded-lg bg-primary text-white text-xs font-bold hover:bg-primary-dark transition-colors"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setEditingId(null)}
                            className="px-3 h-8 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-300 text-xs font-semibold hover:bg-gray-200 transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                        {categoryMediaPickerId === cat.id && (
                          <div className="rounded-xl border border-gray-200 p-3 dark:border-white/10">
                            <p className="mb-3 text-xs text-gray-500 dark:text-slate-400">Choose an image from the media library for this category.</p>
                            {categoryMediaLoading ? <p className="py-5 text-center text-sm text-gray-500">Loading images...</p> : categoryMediaItems.length ? (
                              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                                {categoryMediaItems.map((image) => (
                                  <button
                                    key={image.url}
                                    type="button"
                                    onClick={() => selectCategoryImage(cat.id, image.url)}
                                    disabled={cat.image === image.url}
                                    title={image.filename}
                                    aria-label={`Use ${image.filename} as the category image`}
                                    className="relative aspect-square overflow-hidden rounded-lg border border-gray-200 disabled:opacity-60 dark:border-white/10"
                                  >
                                    <img src={image.url} alt={image.altText ?? image.filename} className="h-full w-full object-cover" />
                                    {cat.image === image.url && <span className="absolute inset-x-0 bottom-0 bg-primary/90 px-1 py-0.5 text-[10px] font-semibold text-white">Current</span>}
                                  </button>
                                ))}
                              </div>
                            ) : <p className="py-5 text-center text-sm text-gray-500">No images available yet. Upload an image above first.</p>}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        <p className="font-display font-bold text-sm text-gray-900 dark:text-white">{cat.name}</p>
                        <p className="text-xs text-gray-400 dark:text-slate-500">
                          /{cat.slug} - {subs.length} sub-categories - {cat._count?.products ?? 0} products
                        </p>
                      </>
                    )}
                  </div>
                  {editingId !== cat.id && (
                    <>
                      <a
                        href={`/categories/${cat.slug}`}
                        target="_blank"
                        rel="noreferrer"
                        title="View category products"
                        className="icon-square-btn w-8 h-8 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-primary/10 hover:text-primary transition-colors flex items-center justify-center text-xs"
                      >
                        <FiEye />
                      </a>
                      <button
                        onClick={() => setEditingId(cat.id)}
                        className="px-3 h-8 bg-gray-100 dark:bg-white/5 text-gray-600 dark:text-slate-300 text-xs font-semibold rounded-lg hover:bg-primary/10 hover:text-primary transition-colors"
                      >
                        <FiEdit2 /> Edit
                      </button>
                    </>
                  )}
                  <button
                    onClick={() => deleteCategory(cat.id)}
                    className="icon-square-btn w-8 h-8 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-rose-100 dark:hover:bg-rose-500/10 hover:text-rose-500 transition-colors flex items-center justify-center text-xs"
                  >
                    <FiTrash2 />
                  </button>
                </div>
                {subs.length > 0 && (
                  <div className="px-5 pb-4 space-y-2">
                    {subs.map((sub) => (
                      <div key={sub.id} className="flex flex-wrap items-center gap-3 px-3 py-2.5 bg-gray-50 dark:bg-white/4 rounded-xl">
                        <span className="text-xs text-primary font-bold">↳</span>
                        <p className="flex-1 text-sm font-medium text-gray-700 dark:text-slate-300">{sub.name}</p>
                        <p className="text-xs text-gray-400 dark:text-slate-500">/{sub.slug} - {sub._count?.products ?? 0}</p>
                        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-primary/10 px-3 text-xs font-semibold text-primary transition-colors hover:bg-primary/20">
                          <FiUpload /> Upload image
                          <input type="file" accept="image/*" className="hidden" onChange={(event) => uploadCategoryImage(sub.id, event)} disabled={uploadingId === sub.id} />
                        </label>
                        <button type="button" onClick={() => toggleCategoryMediaPicker(sub.id)} className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-primary/20 bg-white px-3 text-xs font-semibold text-primary transition-colors hover:bg-primary/5 dark:bg-white/5">
                          <FiImage /> {categoryMediaPickerId === sub.id ? "Hide images" : "Choose image"}
                        </button>
                        {categoryMediaPickerId === sub.id && (
                          <div className="w-full rounded-xl border border-gray-200 bg-white p-3 dark:border-white/10 dark:bg-slate-900">
                            <p className="mb-3 text-xs text-gray-500 dark:text-slate-400">Choose an existing image for {sub.name}.</p>
                            {categoryMediaLoading ? <p className="py-5 text-center text-sm text-gray-500">Loading images...</p> : categoryMediaItems.length ? (
                              <div className="grid grid-cols-4 gap-2 sm:grid-cols-6">
                                {categoryMediaItems.map((image) => (
                                  <button key={image.url} type="button" onClick={() => selectCategoryImage(sub.id, image.url)} disabled={sub.image === image.url} title={image.filename} aria-label={`Use ${image.filename} as the category image`} className="relative aspect-square overflow-hidden rounded-lg border border-gray-200 disabled:opacity-60 dark:border-white/10">
                                    <img src={image.url} alt={image.altText ?? image.filename} className="h-full w-full object-cover" />
                                    {sub.image === image.url && <span className="absolute inset-x-0 bottom-0 bg-primary/90 px-1 py-0.5 text-[10px] font-semibold text-white">Current</span>}
                                  </button>
                                ))}
                              </div>
                            ) : <p className="py-5 text-center text-sm text-gray-500">No images available yet. Upload one above first.</p>}
                          </div>
                        )}
                        <button
                          type="button"
                          onClick={() => promoteSubCategory(sub)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary/10 px-3 text-xs font-semibold text-primary transition-colors hover:bg-primary/20"
                          title="Remove parent and make this a main category"
                        >
                          <FiArrowUp /> Make main category
                        </button>
                        <a
                          href={`/categories/${sub.slug}`}
                          target="_blank"
                          rel="noreferrer"
                          title="View sub-category products"
                          className="icon-square-btn w-7 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-primary/10 hover:text-primary transition-colors flex items-center justify-center text-xs"
                        >
                          <FiEye />
                        </a>
                        <button
                          onClick={() => deleteCategory(sub.id)}
                          className="icon-square-btn w-7 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-rose-100 dark:hover:bg-rose-500/10 hover:text-rose-500 transition-colors flex items-center justify-center text-xs"
                        >
                          <FiTrash2 />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center p-4 bg-black/60 backdrop-blur-sm" onClick={() => setDeleteTarget(null)}>
          <div
            className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-gray-100 dark:border-white/8 p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h4 className="font-display font-bold text-gray-900 dark:text-white text-base">Delete Category</h4>
            <p className="mt-2 text-sm text-gray-500 dark:text-slate-400">
              Deleting <strong className="text-gray-900 dark:text-white">{deleteTarget.name}</strong> also deletes its sub-categories.
              {deleteTarget.productCount > 0 && <> Move the {deleteTarget.productCount} products in this category tree to another category first.</>}
            </p>
            {deleteTarget.productCount > 0 && <div className="mt-4">
              <Select
                label="Move products to"
                aria-label="Move products to"
                selectedKeys={moveTo ? [moveTo] : []}
                onChange={(e) => setMoveTo(e.target.value)}
              >
                {categories.filter((c) => !deleteTarget.categoryIds.includes(c.id)).map((c) => (
                  <SelectItem key={c.id}>{c.name} ({c._count?.products ?? 0})</SelectItem>
                ))}
              </Select>
            </div>}\n            <div className="mt-6 flex flex-wrap items-center justify-end gap-2">
              <button
                onClick={() => setDeleteTarget(null)}
                className="px-4 h-9 rounded-xl bg-gray-100 dark:bg-white/5 text-gray-600 dark:text-slate-300 text-sm font-semibold hover:bg-gray-200 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={confirmMoveDelete}
                disabled={deleteTarget.productCount > 0 && !moveTo}
                className="px-4 h-9 rounded-xl bg-rose-500 text-white text-sm font-bold hover:bg-rose-600 transition-colors disabled:opacity-50"
              >
                {deleteTarget.productCount > 0 ? "Move & Delete" : "Delete Category"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ==================== ORDERS (KANBAN) ==================== */
function normalizeBangladeshPhone(value: string) {
  const digits = value.replace(/\D/g, "");
  const local = digits.startsWith("880") ? `0${digits.slice(3)}` : digits;
  return /^01[3-9]\d{8}$/.test(local) ? `880${local.slice(1)}` : "";
}

function AdminOrderSourceReport({ token }: { token: string }) {
  const [data, setData] = useState<{ sourceRows: { source: string; count: number; revenue: number }[]; campaignRows: { source: string; campaign: string; count: number; revenue: number }[]; campaignAvailable: boolean } | null>(null);
  const [groupBy, setGroupBy] = useState<"source" | "campaign">("source");
  const [error, setError] = useState(false);
  const load = () => { setError(false); api("/api/admin/reports/orders-by-source", token).then((response) => { if (!response.ok) throw new Error("Report request failed"); return response.json(); }).then(setData).catch(() => setError(true)); };
  useEffect(() => { load(); }, [token]);
  const rows = groupBy === "campaign" ? (data?.campaignRows ?? []).map((row) => ({ ...row, label: row.campaign })) : (data?.sourceRows ?? []).map((row) => ({ ...row, label: row.source }));
  return <section className="rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/8 dark:bg-white/4 sm:p-6"><div className="mb-4 flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-bold">Orders by source</h2><p className="text-sm text-gray-500">Order count and revenue by traffic source.</p></div><div className="flex items-center gap-2"><label htmlFor="source-report-group" className="text-xs text-gray-500">Group by</label><Select id="source-report-group" aria-label="Group by" selectedKeys={[groupBy]} onChange={(event) => setGroupBy(event.target.value as "source" | "campaign")} className="w-36"><SelectItem key="source">Source</SelectItem>{data?.campaignAvailable ? <SelectItem key="campaign">Campaign</SelectItem> : null}</Select></div></div>{error ? <div className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">Could not load this report. <button className="min-h-11 underline" onClick={load}>Retry</button></div> : !data ? <div className="h-24 animate-pulse rounded-xl bg-gray-100 dark:bg-white/5" /> : rows.length === 0 ? <p className="py-8 text-center text-sm text-gray-500">No order source data yet.</p> : <div className="overflow-x-auto"><table className="w-full min-w-[420px] text-sm"><thead><tr className="border-b text-left text-xs uppercase text-gray-500"><th className="py-3">{groupBy === "campaign" ? "Campaign" : "Source"}</th>{groupBy === "campaign" && <th className="py-3">Source</th>}<th className="py-3 text-right">Orders</th><th className="py-3 text-right">Revenue</th></tr></thead><tbody className="divide-y">{rows.map((row) => <tr key={`${row.source}:${row.label}`}><td className="py-3 font-medium">{row.label}</td>{groupBy === "campaign" && <td className="py-3 text-gray-500">{row.source}</td>}<td className="py-3 text-right">{row.count}</td><td className="py-3 text-right font-semibold">{money(row.revenue)}</td></tr>)}</tbody></table></div>}</section>;
}

function OrderSourceBadge({ order, treatFacebookAsPaid }: { order: Order; treatFacebookAsPaid: boolean }) {
  const attribution = order.shippingDetails?._source;
  const source = attribution?.source ?? "Direct";
  const medium = displayOrderSourceMedium(attribution, treatFacebookAsPaid);
  return <span className="inline-flex items-center gap-1 rounded-full bg-violet-50 px-2 py-1 text-[10px] font-semibold text-violet-700 dark:bg-violet-500/10 dark:text-violet-300">{source}{medium === "Paid" && <span className="rounded bg-violet-600 px-1 text-[9px] text-white">Ad</span>}</span>;
}


function HoldToConfirmButton({ label, holdLabel, onConfirm, disabled }: { label: string; holdLabel?: string; onConfirm: () => void; disabled?: boolean }) {
  const [progress, setProgress] = useState(0);
  const rafRef = useRef<number | null>(null);
  const startRef = useRef(0);
  const HOLD_MS = 1200;
  function stop() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    setProgress(0);
  }
  function start() {
    if (disabled) return;
    startRef.current = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - startRef.current) / HOLD_MS);
      setProgress(p);
      if (p >= 1) { stop(); onConfirm(); return; }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }
  return (
    <button
      type="button"
      disabled={disabled}
      onPointerDown={start}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      className="relative min-h-11 w-full select-none overflow-hidden rounded-xl bg-rose-600 px-4 text-sm font-bold text-white transition-transform active:scale-[0.98] disabled:opacity-50"
      style={{ touchAction: "none" }}
    >
      <span className="absolute inset-y-0 left-0 bg-rose-800/70" style={{ width: `${progress * 100}%` }} aria-hidden="true" />
      <span className="relative">{progress > 0 ? (holdLabel ?? "Keep holding…") : label}</span>
    </button>
  );
}

function AdminOrders({ token, config, isAdmin, canViewIncompleteCheckouts, focusIncompleteCheckouts, initialOrderId, onInitialOrderOpened, language }: { token: string; config: Config; isAdmin: boolean; canViewIncompleteCheckouts: boolean; focusIncompleteCheckouts: boolean; initialOrderId?: string | null; onInitialOrderOpened?: () => void; language: "en" | "bn" }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [totalOrders, setTotalOrders] = useState(0);
  const [allCount, setAllCount] = useState(0);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [paidCount, setPaidCount] = useState(0);
  const [todayCount, setTodayCount] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [ordersError, setOrdersError] = useState(false);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [paidFilter, setPaidFilter] = useState(false);
  const [search, setSearch] = useState(initialOrderId ?? "");
  const [datePreset, setDatePreset] = useState("all");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [abandonedCount, setAbandonedCount] = useState(0);
  const incompleteCheckoutsRef = useRef<HTMLDivElement>(null);
  const [archivedOrders, setArchivedOrders] = useState<{ id: string; status: string; paymentStatus: string; totalAmount: string; deletedAt: string; courierName?: string | null; courierTrackingId?: string | null }[]>([]);
  const [abandoned, setAbandoned] = useState<{ sessionId: string; name?: string | null; phone?: string | null; email?: string | null; items: { name: string; qty: number; price: number }[]; total: string; updatedAt: string }[]>([]);
  const [view, setView] = useState<"kanban" | "table">(() => {
    try {
      return localStorage.getItem("epic-orders-view") === "kanban" ? "kanban" : "table";
    } catch {
      return "table";
    }
  });
  const [showInfo, setShowInfo] = useState<boolean>(() => typeof window === "undefined" || window.innerWidth >= 1024);
  const [openCourier, setOpenCourier] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [sfBalance, setSfBalance] = useState<number | null>(null);
  const [sfBalVisible, setSfBalVisible] = useState(false);
  const [loadingBal, setLoadingBal] = useState(false);
  const [detail, setDetail] = useState<Order | null>(null);
  const [customerBlocks, setCustomerBlocks] = useState<{ id: string; phone: string | null; ip: string | null; reason: string | null; customer_name: string | null; created_at: string }[]>([]);
  const [blockPhoneOpt, setBlockPhoneOpt] = useState(true);
  const [blockIpOpt, setBlockIpOpt] = useState(true);
  const [blockReason, setBlockReason] = useState("");
  const [blocking, setBlocking] = useState(false);
  const [followUpDraft, setFollowUpDraft] = useState("");
  const [statusHistory, setStatusHistory] = useState<{ id: string; fromStatus: string | null; toStatus: string; paymentStatus: string; createdAt: string; legacy?: boolean }[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [bulkStatus, setBulkStatus] = useState("");
  const [bulkCourier, setBulkCourier] = useState("");

  const loadBlocks = async () => {
    try {
      const res = await api("/api/admin/customer-blocks", token);
      const data = await res.json().catch(() => ({}));
      if (res.ok) setCustomerBlocks(data.blocks ?? []);
    } catch { /* block list is optional */ }
  };
  useEffect(() => { void loadBlocks(); }, []);
  async function blockCustomer(order: Order) {
    setBlocking(true);
    try {
      const res = await api(`/api/admin/orders/${order.id}/block-customer`, token, { method: "POST", body: JSON.stringify({ blockPhone: blockPhoneOpt, blockIp: blockIpOpt, reason: blockReason.trim() || undefined }) });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(`Blocked${data.blockedPhone ? ` phone ${data.blockedPhone}` : ""}${data.blockedIp ? ` IP ${data.blockedIp}` : ""}. They cannot order again.`);
        setBlockReason("");
        void loadBlocks();
      } else toast.error(data.error || "Could not block customer");
    } finally { setBlocking(false); }
  }
  async function unblockCustomer(id: string) {
    const res = await api(`/api/admin/customer-blocks/${id}`, token, { method: "DELETE" });
    if (res.ok) { toast.success("Unblocked"); void loadBlocks(); }
    else toast.error("Could not unblock");
  }

  const getDateRange = () => {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (datePreset === "today") return [today, today];
    if (datePreset === "yesterday") { const d = new Date(today); d.setDate(d.getDate() - 1); return [d, d]; }
    if (datePreset === "7days") { const d = new Date(today); d.setDate(d.getDate() - 6); return [d, today]; }
    if (datePreset === "month") return [new Date(now.getFullYear(), now.getMonth(), 1), today];
    if (datePreset === "custom") return [fromDate ? new Date(`${fromDate}T00:00:00`) : null, toDate ? new Date(`${toDate}T00:00:00`) : null];
    return [null, null];
  };

  const load = async (append = false) => {
    const nextPage = append ? page + 1 : 1;
    setOrdersLoading(true); setOrdersError(false);
    const params = new URLSearchParams({ page: String(nextPage), limit: "20" });
    if (search.trim()) params.set("q", search.trim());
    if (statusFilter !== "ALL") params.set("status", statusFilter);
    if (paidFilter) params.set("paid", "true");
    const [start, end] = getDateRange();
    if (start) params.set("from", start.toLocaleDateString("en-CA"));
    if (end) params.set("to", end.toLocaleDateString("en-CA"));
    try {
      const response = await api(`/api/admin/orders?${params}`, token);
      if (!response.ok) throw new Error("Could not load orders");
      const result = await response.json();
      if (!Array.isArray(result.items)) throw new Error("Invalid order response");
      setOrders((current) => append ? [...current, ...result.items] : result.items);
      setTotalOrders(Number(result.total) || 0); setStatusCounts(result.statusCounts ?? {}); setPaidCount(Number(result.paidCount) || 0);
      setAllCount(Number(result.allCount) || 0);
      setTodayCount(Number(result.todayCount) || 0);
      setPage(nextPage); setHasMore(Boolean(result.hasMore));
    } catch { setOrdersError(true); toast.error("Could not load orders"); }
    finally { setOrdersLoading(false); }
  };

  useEffect(() => {
    setSelectedOrderIds([]);
    const timer = window.setTimeout(() => { void load(); }, search ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [token, canViewIncompleteCheckouts, isAdmin, statusFilter, paidFilter, search, datePreset, fromDate, toDate]);

  useEffect(() => {
    if (canViewIncompleteCheckouts) api("/api/admin/abandoned-checkouts", token).then((r) => r.json()).then((res) => { if (Array.isArray(res?.items)) { setAbandoned(res.items); setAbandonedCount(Number(res.count) || 0); } }).catch(() => toast.error("Could not load incomplete checkouts"));
    if (isAdmin) api("/api/admin/orders/archived", token).then((r) => r.json()).then((res) => Array.isArray(res) && setArchivedOrders(res)).catch(() => toast.error("Could not load archived orders"));
  }, [token, canViewIncompleteCheckouts, isAdmin]);

  useEffect(() => {
    if (window.innerWidth < 768) setView("table");
  }, []);

  useEffect(() => {
    if (!focusIncompleteCheckouts) return;
    const timer = window.setTimeout(() => {
      incompleteCheckoutsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      incompleteCheckoutsRef.current?.focus({ preventScroll: true });
    }, 50);
    return () => window.clearTimeout(timer);
  }, [focusIncompleteCheckouts]);

  useEffect(() => {
    if (!initialOrderId || !orders.length) return;
    const order = orders.find((item) => item.id === initialOrderId);
    if (order) setDetail(order);
    onInitialOrderOpened?.();
  }, [initialOrderId, orders]);

  useEffect(() => {
    if (!detail) { setStatusHistory([]); return; }
    setHistoryLoading(true);
    api(`/api/admin/orders/${detail.id}/status-history`, token).then((response) => response.json()).then((items) => {
      if (Array.isArray(items)) setStatusHistory(items);
      else throw new Error("Could not load status history");
    }).catch(() => { setStatusHistory([]); toast.error("Could not load order status history"); }).finally(() => setHistoryLoading(false));
  }, [detail?.id, token]);

  async function updateStatus(id: string, status: string, paymentStatus: string, refresh = true, confirmActions = true) {
    const previous = orders.find((order) => order.id === id);
    if (confirmActions && status === "CANCELLED" && previous?.status !== "CANCELLED" && !window.confirm("Cancel this order? This changes its order status.")) return false;
    if (confirmActions && (paymentStatus === "PAID" || previous?.paymentStatus === "PAID") && previous?.paymentStatus !== paymentStatus && !window.confirm(paymentStatus === "PAID" ? "Mark this order as paid?" : "Mark this order unpaid?")) return false;
    let followUpAt: string | null | undefined;
    if (status === "HOLD") { const entered = window.prompt("Optional follow-up date (YYYY-MM-DD); leave blank to skip", ""); if (entered === null) return false; if (entered && !/^\d{4}-\d{2}-\d{2}$/.test(entered)) { toast.error("Enter a date as YYYY-MM-DD"); return false; } followUpAt = entered || null; }
    const res = await api(`/api/admin/orders/${id}`, token, { method: "PATCH", body: JSON.stringify({ status, paymentStatus, ...(status === "HOLD" ? { followUpAt } : {}) }) });
    if (res.ok) {
      const updated = await res.json();
      if (refresh) {
        const snapshot = updated.undoSnapshot; if (snapshot && (snapshot.status !== status || snapshot.paymentStatus !== paymentStatus)) toast.custom((t) => <div className="flex items-center gap-3 rounded-xl bg-gray-900 px-4 py-3 text-sm text-white shadow-lg"><span>Order updated</span><button type="button" className="font-bold text-emerald-300 underline" onClick={async () => { toast.dismiss(t.id); const undo = await api(`/api/admin/orders/${id}/undo`, token, { method: "POST", body: JSON.stringify({ expectedStatus: status, expectedPaymentStatus: paymentStatus, expectedUpdatedAt: updated.updatedAt, restoreStatus: snapshot.status, restorePaymentStatus: snapshot.paymentStatus, restoreFollowUpAt: snapshot.followUpAt ?? null, restoreCourierName: snapshot.courierName ?? null, restoreCourierTrackingId: snapshot.courierTrackingId ?? null }) }); if (undo.ok) { toast.success("Order change undone"); load(); } else { const error = await undo.json().catch(() => ({})); toast.error(error.error || "Could not undo; order may have changed"); } }}>Undo</button></div>, { duration: 5000 });
        load();
      }
      return true;
    }
    const data = await res.json().catch(() => ({}));
    toast.error(data.error || "Could not update order");
    return false;
  }

  async function deleteOrders(ids: string[]) {
    const affected = orders.filter((order) => ids.includes(order.id));
    const paidCount = affected.filter((order) => order.paymentStatus === "PAID").length;
    const courierCount = affected.filter((order) => Boolean(order.courierName || order.courierTrackingId)).length;
    const warning = paidCount || courierCount ? `\n\nWarning: ${paidCount} paid and ${courierCount} courier-linked order(s).` : "";
    if (!ids.length || !window.confirm(`Archive ${ids.length} selected order${ids.length > 1 ? "s" : ""}? They will be hidden from active lists, retained in the database, and recorded in the audit log.${warning}`)) return;
    const response = await api(ids.length === 1 ? `/api/admin/orders/${ids[0]}` : "/api/admin/orders/bulk", token, { method: "DELETE", ...(ids.length === 1 ? {} : { body: JSON.stringify({ ids }) }) });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) { toast.error(result.error || "Could not delete orders"); return; }
    setSelectedOrderIds([]); toast.success(`${result.deleted} order${result.deleted === 1 ? "" : "s"} archived; audit record saved`); load();
  }

  async function exportOrdersCsv() {
    const params = new URLSearchParams();
    const dhakaDate = (offsetDays = 0, monthStart = false) => {
      const shifted = new Date(Date.now() + 6 * 60 * 60 * 1000);
      if (monthStart) shifted.setUTCDate(1); else shifted.setUTCDate(shifted.getUTCDate() + offsetDays);
      return shifted.toISOString().slice(0, 10);
    };
    if (datePreset === "today") { params.set("from", dhakaDate()); params.set("to", dhakaDate()); }
    if (datePreset === "yesterday") { params.set("from", dhakaDate(-1)); params.set("to", dhakaDate(-1)); }
    if (datePreset === "7days") { params.set("from", dhakaDate(-6)); params.set("to", dhakaDate()); }
    if (datePreset === "month") { params.set("from", dhakaDate(0, true)); params.set("to", dhakaDate()); }
    if (datePreset === "custom") { if (fromDate) params.set("from", fromDate); if (toDate) params.set("to", toDate); }
    if (statusFilter !== "ALL" && statusFilter !== "PAID") params.set("status", statusFilter);
    if (paidFilter || statusFilter === "PAID") params.set("paid", "true");
    try {
      const response = await api(`/api/admin/orders/export.csv?${params}`, token);
      if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error || "CSV export failed"); }
      const url = URL.createObjectURL(await response.blob()); const link = document.createElement("a"); link.href = url; link.download = `orders-${new Date().toISOString().slice(0, 10)}.csv`; link.click(); URL.revokeObjectURL(url); toast.success("Orders CSV exported with UTF-8 encoding");
    } catch (error) { toast.error(error instanceof Error ? error.message : "CSV export failed"); }
  }

  async function restoreOrder(id: string) {
    const response = await api(`/api/admin/orders/${id}/restore`, token, { method: "POST" });
    if (response.ok) { toast.success("Order restored to active orders"); load(); }
    else toast.error("Could not restore order");
  }

  const courierPrefix: Record<string, string> = { steadfast: "ST", pathao: "PT", redx: "RX", carrybee: "CB" };
  const couriers = [
    { key: "steadfast", label: "Steadfast", enabled: Boolean(config.courierConfig?.steadfast?.enabled) },
    { key: "pathao", label: "Pathao", enabled: Boolean(config.courierConfig?.pathao?.enabled) },
    { key: "redx", label: "RedX", enabled: Boolean(config.courierConfig?.redx?.enabled) },
    { key: "carrybee", label: "CarryBee", enabled: Boolean(config.courierConfig?.carrybee?.enabled) },
  ].filter((c) => c.enabled);

  const courierStats = couriers.map((c) => {
    const parcels = orders.filter((o) => (o.courierName || "").trim().toLowerCase() === c.label.toLowerCase());
    return { ...c, parcels };
  });
  const allParcels = orders.filter((o) => o.courierName);
  const courierTotalAmount = allParcels.reduce((s, o) => s + Number(o.totalAmount), 0);

  async function sendToCourier(o: Order, key: string, refresh = true) {
    const c = couriers.find((x) => x.key === key);
    if (refresh && c && !window.confirm(`Send order #${o.id.slice(0, 6)} to ${c.label}?`)) return false;
    if (!c) return false;
    const phone = normalizeBangladeshPhone(o.shippingDetails?.phone ?? "");
    const address = [o.shippingDetails?.address, o.shippingDetails?.district, o.shippingDetails?.division].filter(Boolean).join(", ").trim();
    if (!phone) { toast.error(`#${o.id.slice(0, 6)}: valid Bangladesh phone is required`); return false; }
    if (!address) { toast.error(`#${o.id.slice(0, 6)}: delivery address is required`); return false; }
    if (key === "steadfast") {
      const res = await api(`/api/admin/orders/${o.id}/send-steadfast`, token, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; consignment?: { tracking_code?: string } };
      if (res.ok) {
        toast.success(`#${o.id.slice(0, 6)} sent via Steadfast ${data.consignment?.tracking_code ?? ""}`);
        if (refresh) load();
      } else toast.error(`#${o.id.slice(0, 6)}: ${data.error || "Steadfast send failed"}`);
      return res.ok;
    }
    if (key === "pathao") {
      const res = await api(`/api/admin/orders/${o.id}/send-pathao`, token, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; consignment?: { consignment_id?: string } };
      if (res.ok) {
        toast.success(`#${o.id.slice(0, 6)} sent via Pathao ${data.consignment?.consignment_id ?? ""}`);
        if (refresh) load();
      } else toast.error(`#${o.id.slice(0, 6)}: ${data.error || "Pathao send failed"}`);
      return res.ok;
    }
    if (key === "redx") {
      const res = await api(`/api/admin/orders/${o.id}/send-redx`, token, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; tracking_id?: string };
      if (res.ok) {
        toast.success(`#${o.id.slice(0, 6)} sent via RedX ${data.tracking_id ?? ""}`);
        if (refresh) load();
      } else toast.error(`#${o.id.slice(0, 6)}: ${data.error || "RedX send failed"}`);
      return res.ok;
    }
    if (key === "carrybee") {
      const res = await api(`/api/admin/orders/${o.id}/send-carrybee`, token, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; consignment_id?: string };
      if (res.ok) {
        toast.success(`#${o.id.slice(0, 6)} sent via CarryBee ${data.consignment_id ?? ""}`);
        if (refresh) load();
      } else toast.error(`#${o.id.slice(0, 6)}: ${data.error || "CarryBee send failed"}`);
      return res.ok;
    }
    const tracking = o.courierTrackingId || `${courierPrefix[c.key] ?? "PC"}-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
    const res = await api(`/api/admin/orders/${o.id}`, token, { method: "PATCH", body: JSON.stringify({ status: "IN_COURIER", courierName: c.label, courierTrackingId: tracking }) });
    if (res.ok) {
      toast.success(`#${o.id.slice(0, 6)} sent via ${c.label}`);
      if (refresh) load();
    } else toast.error(`#${o.id.slice(0, 6)}: courier send failed`);
    return res.ok;
  }

  async function applyBulkStatus() {
    if (!bulkStatus || !selectedOrderIds.length) return;
    if (!window.confirm(`Change status for ${selectedOrderIds.length} selected orders to ${STATUS_LABEL[bulkStatus] ?? bulkStatus}?`)) return;
    const selected = orders.filter((order) => selectedOrderIds.includes(order.id));
    const results = await Promise.all(selected.map(async (order) => ({ order, ok: await updateStatus(order.id, bulkStatus, order.paymentStatus, false, false) })));
    const failures = results.filter((result) => !result.ok);
    toast.success(`${results.length - failures.length} order(s) updated${failures.length ? `; ${failures.length} failed: ${failures.map((result) => `#${result.order.id.slice(0, 6)}`).join(", ")}` : ""}`);
    setSelectedOrderIds([]); setBulkStatus(""); load();
  }

  async function applyBulkCourier() {
    if (!bulkCourier || !selectedOrderIds.length) return;
    if (!window.confirm(`Send ${selectedOrderIds.length} selected orders to ${bulkCourier}?`)) return;
    const selected = orders.filter((order) => selectedOrderIds.includes(order.id));
    const results = await Promise.all(selected.map(async (order) => ({ order, ok: await sendToCourier(order, bulkCourier, false) })));
    const successes = results.filter((result) => result.ok).length;
    const failures = results.filter((result) => !result.ok);
    toast.success(`${successes} sent; ${failures.length} failed${failures.length ? ` (${failures.map((result) => `#${result.order.id.slice(0, 6)}`).join(", ")}) — failed orders stay selected, fix and press Send again to retry` : ""}`);
    setSelectedOrderIds(failures.map((result) => result.order.id)); if (!failures.length) setBulkCourier(""); load();
  }

  const columns = ["PENDING", "HOLD", "CONFIRMED", "PACKED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED", "RETURNED", "EXCHANGE"];
  const columnColor: Record<string, string> = {
    PENDING: "text-amber border-amber/30 bg-amber/5",
    CONFIRMED: "text-primary border-primary/30 bg-primary/5",
    IN_COURIER: "text-indigo-500 border-indigo-500/30 bg-indigo-500/5",
    SHIPPED: "text-blue-500 border-blue-500/30 bg-blue-500/5",
    DELIVERED: "text-emerald border-emerald/30 bg-emerald/5",
    CANCELLED: "text-rose-500 border-rose-500/30 bg-rose-500/5",
  };
  const dotColor: Record<string, string> = {
    PENDING: "bg-amber",
    CONFIRMED: "bg-primary",
    IN_COURIER: "bg-indigo-500",
    SHIPPED: "bg-blue-500",
    DELIVERED: "bg-emerald",
    CANCELLED: "bg-rose-500",
  };

  const sfStatusStyle: Record<string, string> = {
    delivered: "bg-emerald/10 text-emerald",
    partial_delivered: "bg-emerald/10 text-emerald",
    cancelled: "bg-rose-500/10 text-rose-500",
    in_review: "bg-amber/10 text-amber",
    hold: "bg-orange-500/10 text-orange-500",
    unknown: "bg-gray-100 dark:bg-white/8 text-gray-500",
    unknown_approval_pending: "bg-slate-100 dark:bg-white/8 text-slate-500",
    pending: "bg-indigo-500/10 text-indigo-500",
  };
  const sfStatusLabel: Record<string, string> = {
    delivered: "Delivered",
    partial_delivered: "Partially Delivered",
    cancelled: "Cancelled",
    in_review: "In Review",
    hold: "On Hold",
    unknown: "Unknown",
    unknown_approval_pending: "Approval Pending",
    pending: "Pending",
  };
  const courierStatusForOrder = (o: Order) => {
    if (o.courierName?.toLowerCase() === "carrybee") {
      return o.shippingDetails?.carrybeeStatus ? o.shippingDetails.carrybeeStatus.replaceAll("-", " ").replaceAll("_", " ") : "Not synced";
    }
    if (o.courierName?.toLowerCase() === "redx") {
      return o.shippingDetails?.redxStatus ? o.shippingDetails.redxStatus.replaceAll("-", " ") : "Not synced";
    }
    if (o.courierName?.toLowerCase() === "pathao") {
      return o.shippingDetails?.pathaoStatus ?? (o.shippingDetails?.pathaoStatusSlug ? (sfStatusLabel[o.shippingDetails.pathaoStatusSlug] ?? o.shippingDetails.pathaoStatusSlug.replaceAll("_", " ")) : "Not synced");
    }
    const raw = o.shippingDetails?.sfStatus?.trim().toLowerCase();
    // Steadfast can keep a stale "unknown" after a consignment is removed; retain the store order's status.
    if (raw === "unknown") return `Not found in Steadfast - ${STATUS_LABEL[o.status] ?? o.status}`;
    return raw ? (sfStatusLabel[raw] ?? o.shippingDetails?.sfStatus ?? "Not synced") : "Not synced";
  };

  const stats = {
    total: totalOrders,
    today: todayCount,
    cancelled: statusCounts.CANCELLED ?? 0,
    delivered: statusCounts.DELIVERED ?? 0,
    pending: statusCounts.PENDING ?? 0,
    shipped: orders.filter((o) => o.status === "SHIPPED" || o.status === "IN_COURIER").length,
  };
  const sfAgg: Record<string, number> = {};
  orders.forEach((o) => {
    const st = o.shippingDetails?.sfStatus;
    if (st) sfAgg[st] = (sfAgg[st] ?? 0) + 1;
  });

  async function syncCourier(o: Order) {
    setSyncing(o.id);
    try {
      const courierKey = o.courierName?.toLowerCase();
      const syncPath = courierKey === "pathao" ? "sync-pathao" : courierKey === "redx" ? "sync-redx" : courierKey === "carrybee" ? "sync-carrybee" : "sync-steadfast";
      const res = await api(`/api/admin/orders/${o.id}/${syncPath}`, token, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { error?: string; delivery_status?: string; order_status?: string };
      if (res.ok) {
        const status = data.order_status ?? data.delivery_status ?? "";
        toast.success(`Status: ${sfStatusLabel[status] ?? status}`);
        load();
      } else toast.error(data.error || "Sync ব্যর্থ হয়েছে");
    } finally {
      setSyncing(null);
    }
  }

  async function syncAllSteadfast() {
    setSyncingAll(true);
    try {
      let cursor = "", synced = 0, failed = 0;
      do {
        const res = await api(`/api/admin/orders/sync-all-steadfast${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`, token, { method: "POST" });
        const data = (await res.json().catch(() => ({}))) as { error?: string; synced?: number; failed?: number; hasMore?: boolean; nextCursor?: string };
        if (!res.ok) { toast.error(data.error || "Steadfast sync failed"); return; }
        synced += Number(data.synced ?? 0); failed += Number(data.failed ?? 0); cursor = data.nextCursor ?? "";
        if (!data.hasMore) break;
      } while (cursor);
      toast.success(`${synced} parcels synced${failed ? `, ${failed} failed` : ""}`);
      load();
    } finally {
      setSyncingAll(false);
    }
  }

  async function fetchSfBalance() {
    setLoadingBal(true);
    try {
      const res = await api("/api/admin/steadfast/balance", token);
      const data = (await res.json().catch(() => ({}))) as { error?: string; balance?: number };
      if (res.ok && typeof data.balance === "number") setSfBalance(data.balance);
      else toast.error(data.error || "Balance load ব্যর্থ হয়েছে");
    } finally {
      setLoadingBal(false);
    }
  }

  function printOrder(o: Order) {
    const sd = o.shippingDetails ?? {};
    const items = o.orderItems ?? [];
    const win = window.open("", "_blank", "width=480,height=640");
    if (!win) return toast.error("Order update failed");
    const row = (l: string, r: string) => `<tr><td style="padding:3px 0;color:#444">${l}</td><td style="padding:3px 0;text-align:right;font-weight:700">${r}</td></tr>`;
    const itemRows = items.map((it) => `<tr><td style="padding:2px 0;font-size:12px">${it.name}</td><td style="padding:2px 0;font-size:12px;text-align:right">${it.qty} x ${money(it.price)}</td></tr>`).join("");
    const isSf = o.courierName?.toLowerCase() === "steadfast";
    const sfRef = isSf ? sd.sfTrackingCode ?? o.courierTrackingId ?? "" : "";
    const invoiceRef = isSf && sfRef ? `SF-${sfRef}` : `#${o.id.slice(0, 8)}`;
    win.document.write(`<!DOCTYPE html><html><head><title>Invoice ${invoiceRef}</title><style>
      body{width:80mm;margin:0 auto;font-family:'Courier New',monospace;font-size:12px;color:#000}
      h1{font-size:16px;margin:0 0 2px}h3{font-size:13px;margin:0}
      .c{text-align:center}.dashed{border-top:1px dashed #000;margin:6px 0}
      table{width:100%;border-collapse:collapse}
      .mono{font-family:'Courier New',monospace}
      .big{font-size:14px;font-weight:bold;letter-spacing:0.5px}
      @media print{@page{margin:4mm}body{width:auto}}
    </style></head><body>
      <div class="c"><h1>${config.storeName}</h1><p style="font-size:11px;margin:2px 0">${new Date(o.createdAt).toLocaleString()}</p></div>
      <div class="dashed"></div>
      <table>${row("Invoice", invoiceRef)}${row("Customer", sd.name ?? "Guest")}${row("Phone", sd.phone ?? "")}${row("Payment", o.paymentStatus)}${row("Order Status", STATUS_LABEL[o.status] ?? o.status)}</table>
      <div class="dashed"></div>
      <table>${itemRows}</table>
      <div class="dashed"></div>
      <table><tr><td style="padding:3px 0"></td><td style="padding:3px 0"></td></tr>${row("Subtotal", money(o.subtotal ?? o.totalAmount))}${Number(o.shippingCharge) ? row("Shipping", money(o.shippingCharge ?? 0)) : ""}${row("Total", money(o.totalAmount))}</table>
      <div class="dashed"></div>
      <div style="text-align:center;font-size:11px">Address: ${sd.address ?? ""}, ${sd.district ?? ""}</div>
      ${o.courierName ? `<div class="dashed"></div><div style="text-align:center"><b>${o.courierName}</b></div>${invoiceRef.startsWith("SF-") ? `<div class="c" style="font-size:11px;margin-top:3px">Consignment ID: <span class="big">${sfRef}</span></div>` : ""}<div class="c" style="margin-top:2px"><span style="font-size:11px">Delivery Status: </span> <span class="big">${o.shippingDetails?.sfStatus ? courierStatusForOrder(o) : "—"}</span></div>` : ""}
      <div class="dashed"></div>
      <div style="text-align:center">ধন্যবাদ!</div>
    </body></html>`);
    win.document.close();
    win.focus();
    win.print();
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex gap-1 bg-gray-100 dark:bg-white/5 p-1 rounded-xl">
          {(["table", "kanban"] as const).map((v) => (
            <button
              key={v}
              onClick={() => { setView(v); try { localStorage.setItem("epic-orders-view", v); } catch {} }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold capitalize transition-all ${
                view === v ? "bg-white dark:bg-[#1a1a2e] text-gray-900 dark:text-white shadow-sm" : "text-gray-400 dark:text-slate-500"
              }`}
            >
              {v === "kanban" ? "▦ Kanban" : "☰ Table"}
            </button>
          ))}
          <span className="px-3 py-1.5 text-xs font-semibold text-gray-400 dark:text-slate-500 self-center">{orders.length} orders</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {isAdmin && <Button size="sm" variant="bordered" className="min-h-11" onPress={exportOrdersCsv}>Export orders to CSV</Button>}
          {couriers.some((c) => c.key === "steadfast") && (
            <>
              <Button size="sm" variant="flat" onPress={syncAllSteadfast} isLoading={syncingAll}>
                <FiRefreshCw size={12} /> Sync Steadfast
              </Button>
              <div
                onClick={() => sfBalance === null && !loadingBal && fetchSfBalance()}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-white/4 border border-gray-100 dark:border-white/6 text-gray-600 dark:text-slate-300 cursor-pointer"
                title="SteadFast ব্যালেন্স (ক্লিক করে লোড করুন)"
              >
                <FiBox size={12} className="text-primary" />
                <span>SF Balance</span>
                <span className="font-mono font-bold text-gray-900 dark:text-white">
                  {loadingBal ? <FiRefreshCw size={12} className="animate-spin" /> : sfBalance !== null ? (sfBalVisible ? money(sfBalance) : "••••••") : "—"}
                </span>
                <Button
                  isIconOnly
                  type="button"
                  size="sm"
                  variant="light"
                  onPress={() => setSfBalVisible((visible) => !visible)}
                  aria-label={sfBalVisible ? "Hide Steadfast balance" : "Show Steadfast balance"}
                  title={sfBalVisible ? "Hide balance" : "Show balance"}
                  className="ml-1 min-w-8 h-8 text-gray-700 dark:text-slate-200 opacity-100"
                >
                  {sfBalVisible ? <FiEyeOff size={16} strokeWidth={2.5} /> : <FiEye size={16} strokeWidth={2.5} />}
                </Button>
              </div>
            </>
          )}
        </div>
      </div>

      <section aria-label="Order filters" className="space-y-3 rounded-2xl border border-gray-100 bg-white p-3 dark:border-white/8 dark:bg-white/4">
        <div role="tablist" aria-label="Order status" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-1">
          {[{ key: "ALL", label: adminText("All"), count: allCount }, ...["PENDING", "CONFIRMED", "HOLD", "IN_COURIER", "DELIVERED", "CANCELLED"].map((key) => ({ key, label: adminText(STATUS_LABEL[key] ?? key), count: key === "IN_COURIER" ? (statusCounts.IN_COURIER ?? 0) + (statusCounts.SHIPPED ?? 0) : statusCounts[key] ?? 0 })), { key: "PAID", label: adminText("Paid"), count: paidCount }].map((tab) => {
            const active = tab.key === "PAID" ? paidFilter : !paidFilter && statusFilter === tab.key;
            return <button key={tab.key} type="button" role="tab" aria-selected={active} onClick={() => { if (tab.key === "PAID") { setPaidFilter((value) => !value); setStatusFilter("ALL"); } else { setPaidFilter(false); setStatusFilter(tab.key); } }} className={`min-h-11 shrink-0 rounded-xl px-3 text-xs font-semibold ${active ? "bg-primary text-white" : "bg-gray-50 text-gray-600 dark:bg-white/5 dark:text-slate-300"}`}>
              {tab.label}<span className="ml-1.5 opacity-75">{tab.count}</span>
            </button>;
          })}
        </div>
        <div className="grid grid-cols-1 gap-2">
          <Input labelPlacement="outside" aria-label="Search orders" value={search} onValueChange={setSearch} placeholder="Search order ID, phone, or name" size="sm" startContent={<FiEye size={14} />} />
          <DatePresetButtons value={datePreset} onChange={setDatePreset} language={language} />
        </div>
        {datePreset === "custom" && <div className="grid grid-cols-2 gap-2"><input aria-label="Orders from date" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} className="min-h-11 min-w-0 rounded-xl border border-gray-200 px-3 text-sm dark:border-white/10 dark:bg-[#11111a]" /><input aria-label="Orders to date" type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} className="min-h-11 min-w-0 rounded-xl border border-gray-200 px-3 text-sm dark:border-white/10 dark:bg-[#11111a]" /></div>}
        <p className="text-xs text-gray-500">Showing {orders.length} of {totalOrders} matching orders</p>
      </section>

      {selectedOrderIds.length > 0 && <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 rounded-2xl border border-primary/20 bg-white p-3 shadow-lg dark:bg-[#11111a]">
        <span className="mr-auto text-xs font-bold">{selectedOrderIds.length} selected</span>
        <select aria-label="Bulk change status" value={bulkStatus} onChange={(event) => setBulkStatus(event.target.value)} className="min-h-11 rounded-lg border px-2 text-xs dark:bg-[#11111a]"><option value="">Change status</option>{columns.map((status) => <option key={status} value={status}>{STATUS_LABEL[status] ?? status}</option>)}</select>
        <Button size="sm" className="min-h-11" isDisabled={!bulkStatus} onPress={applyBulkStatus}>Apply</Button>
        <select aria-label="Bulk send to courier" value={bulkCourier} onChange={(event) => setBulkCourier(event.target.value)} className="min-h-11 rounded-lg border px-2 text-xs dark:bg-[#11111a]"><option value="">Send to courier</option>{couriers.map((courier) => <option key={courier.key} value={courier.key}>{courier.label}</option>)}</select>
        <Button size="sm" className="min-h-11" isDisabled={!bulkCourier} onPress={applyBulkCourier}>Send selected</Button>
        {isAdmin && <Button size="sm" color="danger" className="min-h-11" onPress={() => deleteOrders(selectedOrderIds)}><FiTrash2 size={12} /> Archive</Button>}
        <Button size="sm" variant="light" className="min-h-11" onPress={() => setSelectedOrderIds([])}>Clear</Button>
      </div>}
      {canViewIncompleteCheckouts && <div ref={incompleteCheckoutsRef} id="incomplete-checkouts" tabIndex={-1} className="scroll-mt-4 rounded-2xl border border-gray-100 bg-white overflow-hidden dark:border-white/6 dark:bg-white/4"><div className="px-4 py-3 border-b border-gray-100 dark:border-white/8"><h3 className="font-bold text-sm">Incomplete Checkouts</h3><p className="text-xs text-gray-400">{abandonedCount} unfinished checkout sessions</p></div>{abandoned.length ? <div className="overflow-x-auto"><table className="w-full text-sm"><thead><tr>{["Last activity","Customer","Contact","Items","Cart total"].map(h=><th key={h} className="text-left p-3 text-xs text-gray-400">{h}</th>)}</tr></thead><tbody>{abandoned.slice(0,20).map(c=><tr key={c.sessionId} className="border-t border-gray-100 dark:border-white/6"><td className="p-3 text-xs">{new Date(c.updatedAt).toLocaleString()}</td><td className="p-3 text-xs">{c.name || "Guest"}</td><td className="p-3 text-xs">{c.phone || c.email || "—"}</td><td className="p-3 text-xs">{(c.items || []).map(i=>`${i.name} × ${i.qty}`).join(", ")}</td><td className="p-3 text-xs font-bold">{money(c.total)}</td></tr>)}</tbody></table></div>:<p className="p-4 text-xs text-gray-400">No incomplete checkout sessions recorded. A session appears after a shopper enters checkout details.</p>}</div>}
      {customerBlocks.length > 0 && <div className="rounded-2xl border border-rose-100 dark:border-rose-500/20 bg-white dark:bg-white/4 overflow-hidden"><div className="px-4 py-3 border-b border-rose-100 dark:border-rose-500/20"><h3 className="font-bold text-sm">Blocked customers ({customerBlocks.length})</h3><p className="text-xs text-gray-400">These phones/IPs cannot place orders on the site</p></div><div className="divide-y divide-gray-50 dark:divide-white/4">{customerBlocks.map((b) => <div key={b.id} className="flex flex-wrap items-center gap-2 px-4 py-3 text-xs"><strong>{b.phone ? `Mobile ${b.phone}` : `IP ${b.ip}`}</strong>{b.customer_name ? <span className="text-gray-500">{b.customer_name}</span> : null}{b.reason ? <span className="rounded-full bg-rose-50 px-2 py-0.5 text-rose-600">{b.reason}</span> : null}<span className="text-gray-400">{new Date(b.created_at).toLocaleDateString()}</span><Button size="sm" variant="flat" className="ml-auto min-h-11" onPress={() => void unblockCustomer(b.id)}>Unblock</Button></div>)}</div></div>}
      {isAdmin && archivedOrders.length > 0 && <div className="rounded-2xl border border-gray-100 dark:border-white/6 bg-white dark:bg-white/4 overflow-hidden"><div className="px-4 py-3 border-b border-gray-100 dark:border-white/8"><h3 className="font-bold text-sm">Archived orders</h3><p className="text-xs text-gray-400">Soft deleted and retained in the database - restore to return to active orders</p></div><div className="overflow-x-auto"><table className="w-full text-sm"><tbody>{archivedOrders.map(o=><tr key={o.id} className="border-t border-gray-100 dark:border-white/6"><td className="p-3 text-xs font-bold text-primary">#{o.id.slice(0,8)}</td><td className="p-3 text-xs">{STATUS_LABEL[o.status] ?? o.status}</td><td className="p-3 text-xs">{o.paymentStatus}</td><td className="p-3 text-xs">{money(o.totalAmount)}</td><td className="p-3 text-xs">{new Date(o.deletedAt).toLocaleString()}</td><td className="p-3 text-right"><Button size="sm" variant="flat" onPress={()=>restoreOrder(o.id)}>Restore</Button></td></tr>)}</tbody></table></div></div>}

      <button
        type="button"
        onClick={() => setShowInfo((v) => !v)}
        className="lg:hidden w-full flex items-center gap-2 text-xs font-semibold text-gray-500 dark:text-slate-400 bg-white dark:bg-white/4 border border-gray-100 dark:border-white/6 rounded-xl px-3 py-2.5 mb-2"
      >
        <span className="flex-1 text-left">Dashboard info & courier parcels</span>
        <span>{showInfo ? "Hide" : "Show"}</span>
        <span className={`transition-transform ${showInfo ? "" : "rotate-180"}`}>▾</span>
      </button>
      {showInfo && (
        <>
      <div className="grid grid-cols-2 sm:grid-cols-4 xl:grid-cols-8 gap-2">
        {[
          { label: "Total", value: stats.total, cls: "text-gray-900 dark:text-white" },
          { label: "Today", value: stats.today, cls: "text-primary" },
          { label: "Pending", value: stats.pending, cls: "text-amber" },
          { label: "Courier", value: stats.shipped, cls: "text-indigo-500" },
          { label: "Delivered", value: stats.delivered, cls: "text-emerald" },
          { label: "Cancelled", value: stats.cancelled, cls: "text-rose-500" },
          { label: "SF: In Review", value: sfAgg.in_review ?? 0, cls: "text-amber" },
          { label: "SF: Delivered", value: sfAgg.delivered ?? 0, cls: "text-emerald" },
        ].map((s) => (
          <div key={s.label} className="bg-white dark:bg-white/4 rounded-xl border border-gray-100 dark:border-white/6 px-3 py-2.5">
            <p className="text-[10px] font-bold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap">{s.label}</p>
            <p className={`text-lg font-extrabold ${s.cls}`}>{s.value}</p>
          </div>
        ))}
      </div>
      {Object.keys(sfAgg).length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(sfAgg).map(([st, n]) => (
            <span key={st} className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${sfStatusStyle[st] ?? "bg-gray-100 dark:bg-white/8 text-gray-500"}`}>
              {sfStatusLabel[st] ?? st}: {n}
            </span>
          ))}
        </div>
      )}

      {couriers.length > 0 && (
        <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-4 border-b border-gray-100 dark:border-white/6">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 shrink-0 rounded-xl bg-gradient-to-br from-indigo-500 to-cyan flex items-center justify-center text-white">
                <FiTruck size={16} />
              </div>
              <div className="min-w-0">
                <h3 className="font-display font-bold text-gray-900 dark:text-white text-sm">Courier Parcels</h3>
                <p className="text-xs text-gray-400 dark:text-slate-500 truncate">
                  {allParcels.length} parcels sent - {money(courierTotalAmount)} total value
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {couriers.map((c) => (
                <span key={c.key} className="shrink-0 text-[10px] font-bold px-2.5 py-1 rounded-full bg-indigo-500/10 text-indigo-500">
                  {c.label}
                </span>
              ))}
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-white/3 border-b border-gray-100 dark:border-white/8">
                <tr>
                  {[["Courier", "Courier"], ["Parcels", "Parcels"], ["Total Amount", "Total Amount"], ["IN_COURIER", STATUS_LABEL.IN_COURIER], ["SHIPPED", STATUS_LABEL.SHIPPED], ["DELIVERED", STATUS_LABEL.DELIVERED], ["", ""]].map(([h, label]) => (
                    <th key={h} className="py-2.5 px-4 text-left text-xs font-semibold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-white/4">
                {courierStats.map((c) => {
                  const count = (st: string) => c.parcels.filter((o) => o.status === st).length;
                  return (
                    <tr key={c.key} className="hover:bg-gray-50/60 dark:hover:bg-white/3">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <span className="w-2 h-2 rounded-full bg-indigo-500" />
                          <span className="text-xs font-bold text-gray-800 dark:text-slate-200">{c.label}</span>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-bold text-xs text-gray-800 dark:text-slate-200">{c.parcels.length}</td>
                      <td className="py-3 px-4 font-bold text-xs text-gray-800 dark:text-slate-200">{money(c.parcels.reduce((s, o) => s + Number(o.totalAmount), 0))}</td>
                      <td className="py-3 px-4 text-xs text-gray-500">{count("IN_COURIER")}</td>
                      <td className="py-3 px-4 text-xs text-gray-500">{count("SHIPPED")}</td>
                      <td className="py-3 px-4 text-xs text-gray-500">{count("DELIVERED")}</td>
                      <td className="py-3 px-4 text-right">
                        <Button size="sm" variant="flat" onPress={() => setOpenCourier(openCourier === c.key ? null : c.key)}>
                          {openCourier === c.key ? "Hide" : "Details"}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {openCourier &&
            courierStats
              .filter((c) => c.key === openCourier)
              .map((c) => (
                <div key={c.key} className="border-t border-gray-100 dark:border-white/6">
                  <div className="px-4 sm:px-5 py-3 text-xs font-bold text-gray-500 dark:text-slate-400">
                    {c.label} parcels ({c.parcels.length})
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <tbody className="divide-y divide-gray-50 dark:divide-white/4">
                        {c.parcels.map((o) => (
                          <tr key={o.id}>
                            <td className="py-2.5 px-4 text-xs text-primary font-bold whitespace-nowrap">#{o.id.slice(0, 8)}</td>
                            <td className="py-2.5 px-4 text-xs text-gray-700 dark:text-slate-300">{o.shippingDetails?.name ?? "Guest"}</td>
                            <td className="py-2.5 px-4 text-xs text-gray-500">{o.courierTrackingId || "—"}</td>
                            <td className="py-2.5 px-4 text-xs text-gray-500">
                              {["steadfast", "pathao", "redx", "carrybee"].includes(o.courierName?.toLowerCase() ?? "") ? (
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold inline-flex items-center gap-1 ${sfStatusStyle[o.shippingDetails?.sfStatus ?? ""] ?? "bg-gray-100 dark:bg-white/8 text-gray-500"}`}>
                                  {courierStatusForOrder(o)}
                                  <button type="button" onClick={() => syncCourier(o)} disabled={syncing === o.id} title="Sync status">
                                    <FiRefreshCw size={10} className={syncing === o.id ? "animate-spin" : ""} />
                                  </button>
                                </span>
                              ) : (
                                <span className="text-xs text-gray-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-bold text-xs text-gray-800 dark:text-slate-200">{money(o.totalAmount)}</td>
                            <td className="py-2.5 px-4">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${o.paymentStatus === "PAID" ? "bg-emerald/10 text-emerald" : "bg-amber/10 text-amber"}`}>
                                {o.paymentStatus}
                              </span>
                            </td>
                            <td className="py-2.5 px-4">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusPill(o.status)}`}>{STATUS_LABEL[o.status] ?? o.status}</span>
                            </td>
                            <td className="py-2.5 px-4 text-xs text-gray-400 whitespace-nowrap">{new Date(o.createdAt).toLocaleDateString()}</td>
                            <td className="py-2.5 px-4">
                              <Button size="sm" variant="light" className="h-7 w-7 min-w-0 px-0" onPress={() => printOrder(o)}>
                                <FiPrinter size={12} />
                              </Button>
                            </td>
                          </tr>
                        ))}
                        {!c.parcels.length && (
                          <tr>
                            <td className="py-4 px-4 text-xs text-gray-400 text-center" colSpan={9}>
                              No parcels for {c.label} yet.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              ))}
                </div>
              )}
        </>
      )}

      {view === "kanban" && typeof window !== "undefined" && window.innerWidth >= 768 ? (
        <div className="hidden gap-4 overflow-x-auto pb-2 md:grid md:grid-cols-2 md:overflow-x-visible xl:grid-cols-3">
          {columns.map((col) => {
            const colOrders = orders.filter((o) => (o.status || "").trim().toUpperCase() === col);
            return (
              <div key={col} className="min-w-[250px] shrink-0 md:min-w-0">
                <div className={`flex items-center gap-2 mb-3 px-3 py-2.5 rounded-xl border ${columnColor[col]}`}>
                  <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor[col]}`} />
                  <span className="text-xs font-bold truncate">{STATUS_LABEL[col] ?? col}</span>
                  <span className="ml-auto shrink-0 min-w-[24px] text-center text-[10px] font-bold px-2 py-0.5 rounded-full bg-white/80 dark:bg-black/25">
                    {colOrders.length}
                  </span>
                </div>
                <div className="space-y-3">
                  {colOrders.map((o) => (
                    <div key={o.id} className="min-w-0 bg-white dark:bg-[#111118] rounded-xl border border-gray-100 dark:border-white/6 p-4 hover:border-primary/20 transition-all hover:shadow-md cursor-pointer" onClick={() => setDetail(o)}>
                      <div className="flex items-start justify-between gap-2 mb-2">
                        <span className="font-mono text-xs font-bold text-primary truncate">#{o.id.slice(0, 6)}</span>
                        <span className={`shrink-0 px-2 py-0.5 rounded-full text-[10px] font-bold ${o.paymentStatus === "PAID" ? "bg-emerald/10 text-emerald" : "bg-amber/10 text-amber"}`}>
                          {o.paymentStatus}
                        </span>
                      </div>
<p className="font-display font-semibold text-sm text-gray-900 dark:text-white truncate">{o.shippingDetails?.name ?? "Guest"}</p>
<p className="text-[10px] text-gray-400 dark:text-slate-500 mt-0.5 truncate">{o.shippingDetails?.phone}</p>
{o.courierName && (
  <div className="mt-2 flex flex-wrap items-center gap-1.5">
    <span className="shrink-0 text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/10 text-indigo-500 font-bold">{o.courierName}</span>
    {o.courierTrackingId && (
      <span className="min-w-0 text-xs px-2 py-0.5 rounded-full bg-slate-100 dark:bg-white/8 text-gray-500 font-mono truncate">{o.courierTrackingId}</span>
    )}
    {["steadfast", "pathao", "redx", "carrybee"].includes(o.courierName?.toLowerCase() ?? "") && o.courierTrackingId && (
      <span className={`w-full shrink-0 text-[10px] px-2 py-0.5 rounded-full font-bold inline-flex items-center gap-1.5 ${sfStatusStyle[o.shippingDetails?.sfStatus ?? ""] ?? "bg-gray-100 dark:bg-white/8 text-gray-500"}`}>
        {courierStatusForOrder(o)}
        <button type="button" onClick={() => syncCourier(o)} disabled={syncing === o.id} className="ml-auto inline-flex items-center gap-1 hover:underline">
          <FiRefreshCw size={10} className={syncing === o.id ? "animate-spin" : ""} /> {syncing === o.id ? "..." : "Sync"}
        </button>
      </span>
    )}
  </div>
)}
                      <div className="flex items-center justify-between gap-2 mt-3 pt-3 border-t border-gray-100 dark:border-white/6">
                        <span className="text-xs text-gray-400 dark:text-slate-500 whitespace-nowrap">{new Date(o.createdAt).toLocaleDateString()}</span>
                        <span className="font-bold text-sm text-gray-900 dark:text-white">{money(o.totalAmount)}</span>
                      </div>
                      <div className="mt-3 min-w-0">
                        <Select size="sm" aria-label="Move status" selectedKeys={[o.status]} onChange={(e) => updateStatus(o.id, e.target.value, o.paymentStatus)} className="w-full">
                          {columns.map((s) => (
                            <SelectItem key={s}>{STATUS_LABEL[s] ?? s}</SelectItem>
                          ))}
                        </Select>
                      </div>
                      <div className="mt-2">
                        <div className="flex gap-2">
                          <Dropdown>
                            <DropdownTrigger>
                              <Button size="sm" variant="flat" className="flex-1 h-8 text-xs font-bold" isDisabled={!couriers.length}>
                                <FiSend size={12} /> {o.courierName ? "Resend" : "Send"}
                              </Button>
                            </DropdownTrigger>
                            <DropdownMenu aria-label="Send to courier" onAction={(key) => sendToCourier(o, key as string)}>
                              {couriers.map((c) => (
                                <DropdownItem key={c.key}>Send via {c.label}</DropdownItem>
                              ))}
                            </DropdownMenu>
                          </Dropdown>
                          <Button size="sm" variant="light" className="shrink-0 h-8 w-8 text-xs font-bold" onPress={() => printOrder(o)}>
                            <FiPrinter size={14} />
                          </Button>
                        </div>
                      </div>
                    </div>
                  ))}
                  {!colOrders.length && <p className="text-xs text-gray-300 dark:text-slate-600 text-center py-3">No orders</p>}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <>
        <div className="space-y-3 md:hidden" aria-label="Mobile order list">
          {ordersLoading && orders.length === 0 && Array.from({ length: 4 }, (_, i) => <div key={i} className="h-56 animate-pulse rounded-2xl bg-gray-100 dark:bg-white/5" />)}
          {ordersError && <div className="rounded-xl bg-rose-50 p-4 text-sm text-rose-700">Could not load orders. <button className="min-h-11 underline" onClick={() => load()}>Retry</button></div>}
          {!ordersLoading && !ordersError && orders.length === 0 && <div className="rounded-xl border border-dashed p-8 text-center text-sm">No orders match these filters.</div>}
          {orders.map((o) => {
            const phone = normalizeBangladeshPhone(o.shippingDetails?.phone ?? "");
            const address = [o.shippingDetails?.address, o.shippingDetails?.district, o.shippingDetails?.division].filter(Boolean).join(", ");
            const items = (o.orderItems ?? []).map((item) => item.name + " ? " + item.qty);
            const nextStatus = o.status === "PENDING" ? "CONFIRMED" : ["CONFIRMED", "PACKED"].includes(o.status) ? "IN_COURIER" : ["IN_COURIER", "SHIPPED"].includes(o.status) ? "DELIVERED" : o.status === "DELIVERED" && o.paymentStatus !== "PAID" ? "PAID" : "";
            const nextLabel = nextStatus === "CONFIRMED" ? "Confirm" : nextStatus === "IN_COURIER" ? "Send to Courier" : nextStatus === "DELIVERED" ? "Mark Delivered" : nextStatus === "PAID" ? "Mark Paid" : "";
            return <article key={o.id} role="button" tabIndex={0} onClick={(event) => { if ((event.target as HTMLElement).closest("button,a,input,select,[role='menu'],[role='menuitem']")) return; setDetail(o); }} onKeyDown={(event) => { if (event.key === "Enter" && event.target === event.currentTarget) setDetail(o); }} className="min-w-0 rounded-2xl border border-gray-100 bg-white p-4 shadow-sm dark:border-white/8 dark:bg-white/4">
              <div className="flex items-start gap-2"><input type="checkbox" aria-label="Select order" className="mt-1 h-5 w-5" checked={selectedOrderIds.includes(o.id)} onChange={(event) => setSelectedOrderIds((ids) => event.target.checked ? [...ids, o.id] : ids.filter((id) => id !== o.id))}/><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-1"><strong>{o.shippingDetails?.name || "Guest"}</strong>{o.duplicateCount ? <span className="rounded-full bg-amber-100 px-2 py-1 text-[10px] font-bold text-amber-800">Same-day duplicate</span> : null}{o.riskCount ? <span className="rounded-full bg-rose-100 px-2 py-1 text-[10px] font-bold text-rose-700">Risk: {o.riskCount}</span> : null}</div><p className="break-all text-xs text-gray-500">{o.shippingDetails?.phone || "No phone"}</p></div><span className="shrink-0 font-mono text-[10px] text-primary">#{o.id}</span></div>
              <div className="mt-2"><OrderSourceBadge order={o} treatFacebookAsPaid={Boolean(config.featureFlags.treatFacebookTrafficAsPaid)} /></div><p className="mt-3 line-clamp-2 text-xs text-gray-600">{address || "No shipping address"}</p><p className="mt-2 line-clamp-2 text-xs text-gray-600">{items.slice(0, 2).join(", ")}{items.length > 2 ? " +" + (items.length - 2) + " more" : ""}</p>
              <div className="mt-3 flex flex-wrap items-center gap-2"><strong className="mr-auto">{money(o.totalAmount)}</strong><span className="rounded-full bg-gray-100 px-2 py-1 text-[10px] font-bold">{o.paymentStatus}</span><span className="rounded-full bg-gray-100 px-2 py-1 text-[10px] font-bold">{STATUS_LABEL[o.status] ?? o.status}</span></div><p className="mt-2 text-[11px] text-gray-400">{new Date(o.createdAt).toLocaleString()}</p>
              <div className="mt-3 grid grid-cols-2 gap-2">{phone ? <><a href={"tel:+" + phone} onClick={(e) => e.stopPropagation()} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-emerald-600 text-xs font-bold text-white"><FiPhone className="mr-2"/>Call</a><a href={"https://wa.me/" + phone} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="inline-flex min-h-11 items-center justify-center rounded-xl bg-green-600 text-xs font-bold text-white">WhatsApp</a></> : <p className="col-span-2 text-center text-xs text-rose-600">Missing or invalid Bangladesh phone</p>}
                {nextStatus === "IN_COURIER" ? <Dropdown><DropdownTrigger><Button size="sm" className="min-h-11" isDisabled={!couriers.length}>Send to Courier</Button></DropdownTrigger><DropdownMenu aria-label="Choose courier" onAction={(key) => { void sendToCourier(o, String(key)); }}>{couriers.map((c) => <DropdownItem key={c.key}>{c.label}</DropdownItem>)}</DropdownMenu></Dropdown> : nextStatus ? <Button size="sm" className="min-h-11" onPress={() => nextStatus === "PAID" ? void updateStatus(o.id, o.status, "PAID") : void updateStatus(o.id, nextStatus, o.paymentStatus)}>{nextLabel}</Button> : <span/>}
                <Dropdown><DropdownTrigger><Button size="sm" variant="flat" className="min-h-11">More</Button></DropdownTrigger><DropdownMenu aria-label="More order actions" onAction={(key) => { const st = String(key); if (st === "CANCELLED" && !window.confirm("Cancel this order?")) return; void updateStatus(o.id, st, o.paymentStatus); }}><DropdownItem key="HOLD">Move to Hold</DropdownItem><DropdownItem key="CANCELLED" className="text-danger">Cancel order</DropdownItem></DropdownMenu></Dropdown><Button size="sm" variant="flat" className="min-h-11" onPress={() => setDetail(o)}>Details</Button>
              </div>
            </article>;
          })}
          {hasMore && <Button className="min-h-11 w-full" variant="flat" isLoading={ordersLoading} onPress={() => load(true)}>Load more orders</Button>}
        </div>
        <div className="hidden overflow-hidden rounded-2xl border border-gray-100 bg-white dark:border-white/6 dark:bg-white/4 md:block">
          {ordersError && <p className="p-4 text-sm text-rose-600">Could not load orders. <button onClick={() => load()}>Retry</button></p>}
          {ordersLoading && orders.length === 0 && <div className="space-y-3 p-4">{Array.from({ length: 5 }, (_, i) => <div key={i} className="h-12 animate-pulse rounded-lg bg-gray-100" />)}</div>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-white/3 border-b border-gray-100 dark:border-white/8">
                <tr>
                  <th className="px-3"><input aria-label="Select all visible orders" type="checkbox" checked={orders.length > 0 && orders.every((order) => selectedOrderIds.includes(order.id))} onChange={(e)=>setSelectedOrderIds(e.target.checked?[...new Set([...selectedOrderIds,...orders.map(o=>o.id)])]:selectedOrderIds.filter((id)=>!orders.some((order)=>order.id===id)))} /></th>
                  {["Order ID", "Customer", "Date", "Total", "Payment", "Status", "Courier", ""].map((h) => (
                    <th key={h} className="py-3 px-4 text-left text-xs font-semibold text-gray-400 dark:text-slate-500 uppercase tracking-wider whitespace-nowrap">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50 dark:divide-white/4">
                {orders.map((o) => (
                  <tr
                      key={o.id}
                      className="hover:bg-gray-50 dark:hover:bg-white/3 transition-colors cursor-pointer"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest("button,select,input,a,label,[role='menu'],[role='menuitem']")) return;
                        setDetail(o);
                      }}
                    >
                    <td className="py-3 px-3"><input type="checkbox" aria-label={`Select order ${o.id}`} checked={selectedOrderIds.includes(o.id)} onChange={(e)=>setSelectedOrderIds((prev)=>e.target.checked?[...prev,o.id]:prev.filter((id)=>id!==o.id))} /></td>
                    <td className="py-3 px-4 text-xs text-primary font-bold">#{o.id.slice(0, 8)}</td>
                    <td className="py-3 px-4 font-medium text-gray-800 dark:text-slate-200 text-xs"><div>{o.shippingDetails?.name ?? "Guest"}</div><div className="mt-1"><OrderSourceBadge order={o} treatFacebookAsPaid={Boolean(config.featureFlags.treatFacebookTrafficAsPaid)} /></div></td>
                    <td className="py-3 px-4 text-gray-400 dark:text-slate-500 text-xs whitespace-nowrap">{new Date(o.createdAt).toLocaleDateString()}</td>
                    <td className="py-3 px-4 font-bold text-xs text-gray-800 dark:text-slate-200">{money(o.totalAmount)}</td>
                    <td className="py-3 px-4">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${o.paymentStatus === "PAID" ? "bg-emerald/10 text-emerald" : "bg-amber/10 text-amber"}`}>
                        {o.paymentStatus}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${statusPill(o.status)}`}>{STATUS_LABEL[o.status] ?? o.status}</span>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[10px] font-bold text-indigo-500">{o.courierName}</span>
                        {o.courierTrackingId && <span className="text-xs font-mono text-gray-400">{o.courierTrackingId}</span>}
                        {["steadfast", "pathao", "redx", "carrybee"].includes(o.courierName?.toLowerCase() ?? "") && (
                          <span className={`inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded-full font-bold w-fit ${sfStatusStyle[o.shippingDetails?.sfStatus ?? ""] ?? "bg-gray-100 dark:bg-white/8 text-gray-500"}`}>
                            {courierStatusForOrder(o)}
                            <button type="button" onClick={() => syncCourier(o)} disabled={syncing === o.id} title="Sync status">
                              <FiRefreshCw size={10} className={syncing === o.id ? "animate-spin" : ""} />
                            </button>
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-1.5">
                        {isAdmin && <Button size="sm" color="danger" variant="light" className="h-8 w-8 min-w-0 px-0" aria-label="Delete order" onPress={() => deleteOrders([o.id])}><FiTrash2 size={12} /></Button>}
                        <Button
                          size="sm"
                          variant={o.paymentStatus === "PAID" ? "flat" : "solid"}
                          color={o.paymentStatus === "PAID" ? "default" : "warning"}
                          onPress={() => updateStatus(o.id, o.status, o.paymentStatus === "PAID" ? "UNPAID" : "PAID")}
                        >
                          {o.paymentStatus === "PAID" ? "Unpay" : "Mark Paid"}
                        </Button>
                        <Dropdown>
                          <DropdownTrigger>
                            <Button size="sm" variant="flat" className="h-8 text-xs font-bold min-w-0" isDisabled={!couriers.length}>
                              <FiSend size={12} /> {o.courierName ? "Resend" : "Send"}
                            </Button>
                          </DropdownTrigger>
                          <DropdownMenu aria-label="Send to courier" onAction={(key) => sendToCourier(o, key as string)}>
                            {couriers.map((c) => (
                              <DropdownItem key={c.key}>Send via {c.label}</DropdownItem>
                            ))}
                          </DropdownMenu>
                        </Dropdown>
                        <Button size="sm" variant="light" className="h-8 w-8 min-w-0 px-0" onPress={() => printOrder(o)}>
                          <FiPrinter size={12} />
                        </Button>
                        <Button size="sm" variant="flat" className="h-8 text-xs font-bold min-w-0 px-2.5" onPress={() => setDetail(o)}>
                          <FiEye size={12} /> Details
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!orders.length && (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-sm text-gray-400 dark:text-slate-500">
                      {ordersLoading ? "Loading orders…" : "No orders match these filters."}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {hasMore && <div className="border-t border-gray-100 p-3 dark:border-white/8"><Button className="min-h-11 w-full" variant="flat" isLoading={ordersLoading} onPress={() => load(true)}>Load more orders</Button></div>}
        </div>
        </>
      )}

      {detail && (
        <div role="presentation" className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/50" onClick={() => setDetail(null)} onKeyDown={(event) => { if (event.key === "Escape") setDetail(null); }}>
          <div
            role="dialog" aria-modal="true" aria-labelledby="order-detail-title" className="w-full sm:max-w-2xl max-h-[92dvh] overflow-y-auto bg-white dark:bg-[#111118] rounded-t-2xl sm:rounded-2xl border border-gray-100 dark:border-white/8 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-gray-100 dark:border-white/6 sticky top-0 bg-white dark:bg-[#111118] z-10">
              <div>
                <p id="order-detail-title" className="font-mono text-sm font-bold text-primary">ORDER #{detail.id.slice(0, 8).toUpperCase()}</p>
                <p className="text-[10px] text-gray-400 dark:text-slate-500 mt-0.5">Placed {new Date(detail.createdAt).toLocaleString("en-GB")}</p>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => printOrder(detail)} className="grid place-items-center w-8 h-8 rounded-lg border border-gray-200 dark:border-white/10 text-gray-500 hover:text-primary hover:border-primary/40 transition-colors" title="Print">
                  <FiPrinter size={14} />
                </button>
                <button type="button" aria-label="Close order details" onClick={() => setDetail(null)} className="grid min-h-11 min-w-11 place-items-center rounded-lg border border-gray-200 dark:border-white/10 text-gray-500 hover:text-rose-500 transition-colors" title="Close">
                  <FiX size={16} />
                </button>
              </div>
            </div>

            <div className="px-5 py-4 space-y-4">
              <div className="flex flex-wrap gap-2">
                <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${statusPill(detail.status)}`}>{STATUS_LABEL[detail.status] ?? detail.status}</span>
                <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${detail.paymentStatus === "PAID" ? "bg-emerald/10 text-emerald" : "bg-amber/10 text-amber"}`}>
                  Payment: {detail.paymentStatus}
                </span>
                {detail.courierName && (
                  <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-indigo-500/10 text-indigo-500">
                    {detail.courierName}{detail.courierTrackingId ? ` - ${detail.courierTrackingId}` : ""}
                  </span>
                )}
              </div>

              {(() => {
                const source = detail.shippingDetails?._source;
                const optionalRows = [["Referrer", source?.referrer], ["Landing page", source?.landingPage], ["Click ID", source?.clickIdType && source.clickIdValue ? `${source.clickIdType}: ${source.clickIdValue}` : undefined]] as const;
                return <div className="rounded-xl border border-gray-100 p-4 dark:border-white/6"><p className="mb-3 text-[10px] font-bold uppercase tracking-wider text-gray-400">Order Source</p><div className="space-y-2 text-xs"><p className="flex justify-between gap-3"><span>Source</span><span className="font-semibold">{source?.source ?? "Direct"}{displayOrderSourceMedium(source, Boolean(config.featureFlags.treatFacebookTrafficAsPaid)) === "Paid" && <span className="ml-2 rounded bg-violet-600 px-1.5 py-0.5 text-[9px] text-white">Ad</span>}</span></p><p className="flex justify-between gap-3"><span>Medium</span><span>{displayOrderSourceMedium(source, Boolean(config.featureFlags.treatFacebookTrafficAsPaid))}</span></p>{([["Campaign", source?.campaign], ["Campaign ID", source?.campaignId], ["Ad set", source?.adSet], ["Ad", source?.ad], ["Placement", source?.placement]] as const).map(([label, value]) => <p key={label} className="flex justify-between gap-3"><span>{label}</span><span className="max-w-[65%] break-all text-right">{value || "–"}</span></p>)}{optionalRows.filter(([, value]) => value).map(([label, value]) => <p key={label} className="flex justify-between gap-3"><span>{label}</span><span className="max-w-[65%] break-all text-right">{value}</span></p>)}</div></div>;
              })()}

              <div className="rounded-xl border border-gray-100 dark:border-white/6 p-4">
                <p className="text-[10px] uppercase tracking-wider font-bold text-gray-400 dark:text-slate-500 mb-3">Customer Details</p>
                <div className="grid grid-cols-1 gap-2 text-xs">
                  <p className="flex items-center gap-2 text-gray-800 dark:text-slate-200 font-semibold"><FiUser className="text-primary" /> {detail.shippingDetails?.name ?? "Guest"}</p>
                  <p className="flex items-center gap-2 text-gray-700 dark:text-slate-300"><FiPhone className="text-primary" /> {detail.shippingDetails?.phone ?? "—"}</p>
                  <p className="flex items-center gap-2 text-gray-700 dark:text-slate-300"><FiMail className="text-primary" /> {detail.shippingDetails?.email || "—"}</p>
                  <p className="flex items-center gap-2 text-gray-700 dark:text-slate-300"><FiActivity className="text-primary" /> IP: {detail.ipAddress || "—"}</p>
                  <p className="flex items-start gap-2 text-gray-700 dark:text-slate-300">
                    <FiTruck className="text-primary mt-0.5 shrink-0" />
                    <span>
                      {[detail.shippingDetails?.address, detail.shippingDetails?.district, detail.shippingDetails?.division].filter(Boolean).join(", ") || "—"}
                    </span>
                  </p>
                </div>
              </div>

              <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-4 dark:border-rose-500/20 dark:bg-rose-500/5">
                <p className="text-[10px] uppercase tracking-wider font-bold text-rose-500 mb-1">Block customer (fake order)</p>
                <p className="mb-3 text-xs text-gray-500">Blocked phone/IP cannot place orders anywhere on the site again.</p>
                <div className="mb-3 grid grid-cols-1 gap-2 text-sm sm:grid-cols-2">
                  <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={blockPhoneOpt} onChange={(e) => setBlockPhoneOpt(e.target.checked)} /> Mobile: {detail.customerPhone || detail.shippingDetails?.phone || "—"}</label>
                  <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="h-5 w-5" checked={blockIpOpt} onChange={(e) => setBlockIpOpt(e.target.checked)} /> IP: {detail.ipAddress || "—"}</label>
                </div>
                <Input labelPlacement="outside" label="Reason (optional)" placeholder="e.g. Fake order / COD refusal" value={blockReason} onValueChange={setBlockReason} className="mb-3" />
                <HoldToConfirmButton label="Hold to block customer" holdLabel="Keep holding to block…" disabled={blocking || (!blockPhoneOpt && !blockIpOpt)} onConfirm={() => void blockCustomer(detail)} />
              </div>

              <div className="rounded-xl border border-gray-100 dark:border-white/6 p-4">
                <p className="text-[10px] uppercase tracking-wider font-bold text-gray-400 dark:text-slate-500 mb-3">Items</p>
                <div className="space-y-2">
                  {(detail.orderItems ?? []).map((item, i) => (
                    <div key={i} className="flex items-center justify-between gap-3 text-xs">
                      <span className="text-gray-800 dark:text-slate-200">
                        {item.name} <span className="text-gray-400">× {item.qty}</span>
                        {item.sku && <span className="ml-2 font-mono text-[10px] text-gray-400">{item.sku}</span>}
                      </span>
                      <strong className="whitespace-nowrap text-gray-900 dark:text-white">{money(Number(item.price) * Number(item.qty))}</strong>
                    </div>
                  ))}
                </div>
                <div className="mt-3 pt-3 border-t border-dashed border-gray-100 dark:border-white/6 space-y-1.5 text-xs">
                  <div className="flex justify-between text-gray-500 dark:text-slate-400"><span>Subtotal</span><strong className="text-gray-800 dark:text-slate-200">{money(detail.subtotal ?? 0)}</strong></div>
                  {Number(detail.discountAmount) > 0 && (
                    <div className="flex justify-between text-emerald"><span>Discount{detail.coupon ? ` (${detail.coupon.code})` : ""}</span><strong>- {money(detail.discountAmount ?? 0)}</strong></div>
                  )}
                  <div className="flex justify-between text-gray-500 dark:text-slate-400"><span>Shipping{detail.shippingDetails?.shippingOptionName ? ` - ${detail.shippingDetails.shippingOptionName}` : ""}</span><strong className="text-gray-800 dark:text-slate-200">{money(detail.shippingCharge ?? 0)}</strong></div>
                  <div className="flex justify-between pt-2 border-t border-gray-100 dark:border-white/6 font-bold text-sm text-gray-900 dark:text-white">
                    <span>Total</span><span>{money(detail.totalAmount)}</span>
                  </div>
                </div>
              </div>

              {detail.status === "HOLD" && <div className="rounded-xl border border-violet-200 bg-violet-50 p-4 dark:border-violet-500/20 dark:bg-violet-500/5"><label className="block text-xs font-semibold">Optional Hold follow-up date<input type="date" value={followUpDraft || detail.followUpAt?.slice(0, 10) || ""} onChange={(event) => setFollowUpDraft(event.target.value)} className="mt-2 min-h-11 w-full rounded-lg border bg-white px-3 dark:bg-[#151522]" /></label><Button className="mt-2 min-h-11" size="sm" onPress={async () => { const response = await api(`/api/admin/orders/${detail.id}`, token, { method: "PATCH", body: JSON.stringify({ followUpAt: followUpDraft || null }) }); if (response.ok) { setDetail({ ...detail, followUpAt: followUpDraft ? `${followUpDraft}T00:00:00.000Z` : null }); toast.success("Follow-up date saved"); load(); } else toast.error("Could not save follow-up date"); }}>Save follow-up date</Button></div>}
              <div className="rounded-xl border border-gray-100 dark:border-white/6 p-4 space-y-3">
                <div>
                  <p className="text-[10px] uppercase tracking-wider font-bold text-gray-400 dark:text-slate-500 mb-2">Change Status</p>
                  <Select size="sm" aria-label="Order status" selectedKeys={[detail.status]} onChange={(e) => { updateStatus(detail.id, e.target.value, detail.paymentStatus); setDetail(null); }} className="w-full">
                    {columns.map((s) => (<SelectItem key={s}>{STATUS_LABEL[s] ?? s}</SelectItem>))}
                  </Select>
                </div>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant={detail.paymentStatus === "PAID" ? "flat" : "solid"}
                    color={detail.paymentStatus === "PAID" ? "default" : "warning"}
                    onPress={() => { updateStatus(detail.id, detail.status, detail.paymentStatus === "PAID" ? "UNPAID" : "PAID"); setDetail(null); }}
                    className="flex-1"
                  >
                    {detail.paymentStatus === "PAID" ? "Mark Unpaid" : "Mark Paid"}
                  </Button>
                  <Dropdown>
                    <DropdownTrigger>
                      <Button size="sm" variant="flat" className="flex-1 text-xs font-bold" isDisabled={!couriers.length}>
                        <FiSend size={12} /> Send to courier
                      </Button>
                    </DropdownTrigger>
                    <DropdownMenu aria-label="Send to courier" onAction={(key) => { sendToCourier(detail, key as string); setDetail(null); }}>
                      {couriers.map((c) => (<DropdownItem key={c.key}>Send via {c.label}</DropdownItem>))}
                    </DropdownMenu>
                  </Dropdown>
                </div>
              </div>
              <div className="rounded-xl border border-gray-100 p-4 dark:border-white/6">
                <p className="mb-3 text-[10px] font-bold uppercase tracking-wider text-gray-400">Status history</p>
                {historyLoading ? <p className="text-xs text-gray-500">Loading history…</p> : <ol className="space-y-2">{statusHistory.map((entry) => <li key={entry.id} className="flex flex-wrap justify-between gap-2 text-xs"><span>{entry.fromStatus ? `${STATUS_LABEL[entry.fromStatus] ?? entry.fromStatus} → ` : "Created as "}{STATUS_LABEL[entry.toStatus] ?? entry.toStatus} - {entry.paymentStatus}{entry.legacy ? " (history tracking started from current status)" : ""}</span><time className="text-gray-400">{new Date(entry.createdAt).toLocaleString()}</time></li>)}</ol>}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ==================== SHARED CARD WRAPPER ==================== */
function Card({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="space-y-5 max-w-3xl">
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
          <h3 className="font-display font-bold text-gray-900 dark:text-white">{title}</h3>
          {action}
        </div>
        {children}
      </div>
    </div>
  );
}

function ListCard<T>({ items, empty, render }: { items: T[]; empty: string; render: (item: T) => React.ReactNode }) {
  return (
    <div className="space-y-3">
      {items.length ? items.map((item, i) => <div key={i}>{render(item)}</div>) : <p className="text-sm text-gray-400 dark:text-slate-500">{empty}</p>}
    </div>
  );
}

/* ==================== COUPONS ==================== */
function AdminCoupons({ token }: { token: string }) {
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [creating, setCreating] = useState(false);

  const load = () => {
    api("/api/admin/coupons", token)
      .then((r) => r.json())
      .then((res) => Array.isArray(res) && setCoupons(res))
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, [token]);

  async function createCoupon(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const res = await api("/api/admin/coupons", token, {
        method: "POST",
        body: JSON.stringify({
          code: String(f.get("code")).toUpperCase(),
          type: f.get("type"),
          value: Number(f.get("value")),
          minSpend: f.get("minSpend") ? Number(f.get("minSpend")) : undefined,
          usageLimit: f.get("usageLimit") ? Number(f.get("usageLimit")) : undefined,
        }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      toast.success("Coupon created!");
      setCreating(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create coupon");
    }
  }

  async function deleteCoupon(id: string) {
    if (confirm("Delete this coupon code?")) {
      await api(`/api/admin/coupons/${id}`, token, { method: "DELETE" });
      toast.success("Coupon deleted");
      load();
    }
  }

  return (
    <Card
      title={`Promo Coupons & Vouchers (${coupons.length})`}
      action={
        <button
          onClick={() => setCreating((v) => !v)}
          className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all"
        >
          {creating ? <><FiX /> Cancel</> : <><FiPlus /> New Coupon</>}
        </button>
      }
    >
      {creating && (
        <form onSubmit={createCoupon} className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5 p-5 bg-gray-50 dark:bg-white/4 rounded-xl border border-gray-200 dark:border-white/8">
          <Input labelPlacement="outside" label="Coupon Code" name="code" placeholder="SAVE20" isRequired />
          <Select label="Discount Type" name="type" defaultSelectedKeys={["PERCENTAGE"]}>
            <SelectItem key="PERCENTAGE">Percentage (%)</SelectItem>
            <SelectItem key="FLAT">Flat Amount (BDT)</SelectItem>
          </Select>
          <Input labelPlacement="outside" label="Discount Value" name="value" type="number" isRequired placeholder="15" />
          <Input labelPlacement="outside" label="Minimum Spend (BDT)" name="minSpend" type="number" placeholder="1000" />
          <Input labelPlacement="outside" label="Usage Limit" name="usageLimit" type="number" placeholder="100" />
          <button type="submit" className="sm:col-span-2 h-10 bg-primary text-white font-display font-bold rounded-xl hover:bg-primary-dark transition-colors">
            Save Coupon
          </button>
        </form>
      )}
      <ListCard
        items={coupons}
        empty="No coupons yet. Create one to start offering discounts."
        render={(c: Coupon) => (
          <div className="flex items-center justify-between p-4 bg-white dark:bg-white/4 rounded-xl border border-gray-100 dark:border-white/6">
            <div>
              <strong className="font-mono font-bold text-sm text-gray-900 dark:text-white">{c.code}</strong>
              <div className="text-xs text-gray-400 dark:text-slate-500">
                {c.type === "PERCENTAGE" ? `${c.value}% OFF` : `৳ ${c.value} OFF`} - Used: {c.usedCount} times
              </div>
            </div>
            <button
              onClick={() => deleteCoupon(c.id)}
              className="icon-square-btn w-7 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-rose-100 dark:hover:bg-rose-500/10 hover:text-rose-500 transition-colors flex items-center justify-center text-xs"
            >
              <FiTrash2 />
            </button>
          </div>
        )}
      />
    </Card>
  );
}

/* ==================== REVIEWS ==================== */
function AdminReviews({ token }: { token: string }) {
  const [reviews, setReviews] = useState<Review[]>([]);
  const [reviewPage, setReviewPage] = useState(1);
  const [reviewsHasMore, setReviewsHasMore] = useState(false);
  const [reviewsLoadingMore, setReviewsLoadingMore] = useState(false);

  const load = (page = 1, append = false) => {
    api(`/api/admin/reviews?page=${page}&limit=30`, token)
      .then((r) => r.json())
      .then((res) => { if (Array.isArray(res.items)) { setReviews((current) => append ? [...current, ...res.items] : res.items); setReviewPage(page); setReviewsHasMore(Boolean(res.hasMore)); } })
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, [token]);

  async function toggleApprove(id: string, isApproved: boolean) {
    await api(`/api/admin/reviews/${id}`, token, { method: "PATCH", body: JSON.stringify({ isApproved: !isApproved }) });
    toast.success("Review status updated");
    load();
  }

  async function deleteReview(id: string) {
    await api(`/api/admin/reviews/${id}`, token, { method: "DELETE" });
    toast.success("Review deleted");
    load();
  }

  return (
    <Card title={`Product Reviews Moderation (${reviews.length})`}>
      <ListCard
        items={reviews}
        empty="No customer reviews yet. Approved reviews appear on the storefront."
        render={(r: Review) => (
          <div className="p-4 bg-white dark:bg-white/4 rounded-xl border border-gray-100 dark:border-white/6">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <strong className="text-sm text-gray-900 dark:text-white">{r.product?.name}</strong>
                <div className="text-xs text-gray-400 dark:text-slate-500 mt-0.5">
                  by {r.user?.name} ({r.user?.email})
                </div>
              </div>
              <div className="flex items-center gap-0.5 text-amber">
                {[1, 2, 3, 4, 5].map((s) => (
                  <FiStar key={s} fill={s <= r.rating ? "#f59e0b" : "none"} className="text-xs" />
                ))}
              </div>
            </div>
            {r.comment && <p className="mt-2 text-sm text-gray-600 dark:text-slate-400">&quot;{r.comment}&quot;</p>}
            <div className="flex items-center gap-2 mt-3">
              <Button size="sm" color={r.isApproved ? "success" : "default"} variant={r.isApproved ? "solid" : "flat"} onPress={() => toggleApprove(r.id, r.isApproved)}>
                {r.isApproved ? "Approved ✓" : "Pending Moderation"}
              </Button>
              <Button size="sm" color="danger" variant="flat" onPress={() => deleteReview(r.id)}>
                Delete
              </Button>
            </div>
          </div>
        )}
      />
      {reviewsHasMore && <button type="button" disabled={reviewsLoadingMore} onClick={async () => { setReviewsLoadingMore(true); await load(reviewPage + 1, true); setReviewsLoadingMore(false); }} className="min-h-11 w-full rounded-xl border text-sm font-semibold">{reviewsLoadingMore ? "Loading…" : "Load more reviews"}</button>}
    </Card>
  );
}

/* ==================== STAFF ==================== */
function AdminStaff({ token }: { token: string }) {
  const [staff, setStaff] = useState<StaffUser[]>([]);
  const [creating, setCreating] = useState(false);

  const load = () => {
    api("/api/admin/staff", token)
      .then((r) => r.json())
      .then((res) => Array.isArray(res) && setStaff(res))
      .catch(() => {});
  };

  useEffect(() => {
    load();
  }, [token]);

  async function createStaff(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    try {
      const res = await api("/api/admin/staff", token, {
        method: "POST",
        body: JSON.stringify({ name: f.get("name"), email: f.get("email"), password: f.get("password"), staffType: f.get("staffType") }),
      });
      if (!res.ok) throw new Error((await res.json()).error);
      toast.success("Staff account created!");
      setCreating(false);
      load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create staff");
    }
  }

  async function removeStaff(id: string) {
    if (confirm("Remove this staff user?")) {
      await api(`/api/admin/staff/${id}`, token, { method: "DELETE" });
      toast.success("Staff account removed");
      load();
    }
  }

  return (
    <Card
      title={`Staff Team & Access Control (${staff.length})`}
      action={
        <button
          onClick={() => setCreating((v) => !v)}
          className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all"
        >
          {creating ? <><FiX /> Cancel</> : <><FiPlus /> Add Staff</>}
        </button>
      }
    >
      {creating && (
        <form onSubmit={createStaff} className="grid grid-cols-1 sm:grid-cols-2 gap-4 mb-5 p-5 bg-gray-50 dark:bg-white/4 rounded-xl border border-gray-200 dark:border-white/8">
          <Input labelPlacement="outside" label="Staff Name" name="name" isRequired />
          <Input labelPlacement="outside" label="Staff Email" name="email" type="email" isRequired />
          <Input labelPlacement="outside" label="Password" name="password" type="password" minLength={12} isRequired description="At least 12 characters with uppercase, lowercase, a number, and a symbol." />
          <Select label="Staff Role Type" name="staffType" defaultSelectedKeys={["ORDER_MANAGER"]}>
            <SelectItem key="ORDER_MANAGER">Order Manager</SelectItem>
            <SelectItem key="PRODUCT_MANAGER">Product Manager</SelectItem>
          </Select>
          <button type="submit" className="sm:col-span-2 h-10 bg-primary text-white font-display font-bold rounded-xl hover:bg-primary-dark transition-colors">
            Create Staff Account
          </button>
        </form>
      )}
      <ListCard
        items={staff}
        empty="No staff members yet. Add team members to manage orders or products."
        render={(s: StaffUser) => (
          <div className="flex items-center gap-3 justify-between p-4 bg-white dark:bg-white/4 rounded-xl border border-gray-100 dark:border-white/6">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-primary to-cyan flex items-center justify-center text-white text-xs font-bold">
                {s.name?.[0]?.toUpperCase() ?? "S"}
              </div>
              <div>
                <strong className="text-sm text-gray-900 dark:text-white">{s.name}</strong>
                <div className="text-xs text-gray-400 dark:text-slate-500">{s.email} - {s.staffType}</div>
              </div>
            </div>
            <button
              onClick={() => removeStaff(s.id)}
              className="icon-square-btn w-7 h-7 rounded-lg bg-gray-100 dark:bg-white/5 text-gray-500 dark:text-slate-400 hover:bg-rose-100 dark:hover:bg-rose-500/10 hover:text-rose-500 transition-colors flex items-center justify-center text-xs"
            >
              <FiTrash2 />
            </button>
          </div>
        )}
      />
    </Card>
  );
}

/* ==================== MARKETING ==================== */
type ActivityEntry = { id: string; actorId: string; actorName: string; actorEmail: string; action: string; entityType: string; entityId?: string | null; before?: unknown; after?: unknown; createdAt: string };
function ActivityLogPage({ token }: { token: string }) {
  const [items, setItems] = useState<ActivityEntry[]>([]);
  const [actors, setActors] = useState<{ actorId: string; actorName: string; actorEmail: string }[]>([]);
  const [user, setUser] = useState(""); const [type, setType] = useState(""); const [from, setFrom] = useState(""); const [to, setTo] = useState(""); const [page, setPage] = useState(1); const [total, setTotal] = useState(0); const [error, setError] = useState("");
  const [datePreset, setDatePreset] = useState("custom");
  const applyDatePreset = (preset: string) => { setDatePreset(preset); const dhakaNow = new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Dhaka" })); const iso = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`; const end = iso(dhakaNow); if (preset === "all") setFrom(""), setTo(""); else if (preset === "today") setFrom(end), setTo(end); else if (preset === "yesterday") { dhakaNow.setDate(dhakaNow.getDate() - 1); setFrom(iso(dhakaNow)); setTo(iso(dhakaNow)); } else if (preset === "7days") { const start = new Date(dhakaNow); start.setDate(start.getDate() - 6); setFrom(iso(start)); setTo(end); } else if (preset === "month") { setFrom(`${end.slice(0, 7)}-01`); setTo(end); } };
  useEffect(() => {
    const params = new URLSearchParams({ page: String(page) }); if (user) params.set("user", user); if (type) params.set("type", type); if (from) params.set("from", from); if (to) params.set("to", to);
    api(`/api/admin/activity?${params}`, token).then(async (response) => { const data = await response.json(); if (!response.ok) throw new Error(data.error || "Could not load activity"); setItems(data.items); setActors(data.actors); setTotal(data.total); setError(""); }).catch((e) => setError(e instanceof Error ? e.message : "Could not load activity"));
  }, [token, page, user, type, from, to]);
  return <section className="space-y-4 rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/8 dark:bg-white/4 sm:p-6"><div><h2 className="text-lg font-bold">Activity Log</h2><p className="text-xs text-gray-500">Admin-only, read-only history of changes and exports.</p></div>
    <DatePresetButtons value={datePreset} onChange={applyDatePreset} />
    <div className="grid grid-cols-1 gap-2 sm:grid-cols-4"><select aria-label="Filter by user" value={user} onChange={(e) => { setUser(e.target.value); setPage(1); }} className="min-h-11 rounded-lg border px-3 text-sm dark:bg-[#11111a]"><option value="">All users</option>{actors.map((a) => <option key={a.actorId} value={a.actorId}>{a.actorName} ({a.actorEmail})</option>)}</select><select aria-label="Filter by activity type" value={type} onChange={(e) => { setType(e.target.value); setPage(1); }} className="min-h-11 rounded-lg border px-3 text-sm dark:bg-[#11111a]"><option value="">All activity</option>{["CREATE", "UPDATE", "STATUS_CHANGE", "MARK_PAID", "UNDO", "SOFT_DELETE", "RESTORE", "DELETE", "UPDATE_SETTINGS", "EXPORT"].map((v) => <option key={v}>{v}</option>)}</select><input aria-label="Activity from date" type="date" value={from} onChange={(e) => { setDatePreset("custom"); setFrom(e.target.value); setPage(1); }} className="min-h-11 rounded-lg border px-3 text-sm dark:bg-[#11111a]"/><input aria-label="Activity to date" type="date" value={to} onChange={(e) => { setDatePreset("custom"); setTo(e.target.value); setPage(1); }} className="min-h-11 rounded-lg border px-3 text-sm dark:bg-[#11111a]"/></div>
    {error ? <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-700">{error}</p> : !items.length ? <p className="rounded-xl border border-dashed p-8 text-center text-sm text-gray-500">No activity for these filters.</p> : <div className="space-y-2">{items.map((entry) => <article key={entry.id} className="rounded-xl border border-gray-100 p-3 dark:border-white/8"><div className="flex flex-wrap items-baseline justify-between gap-2"><p className="text-sm font-semibold">{entry.action} - {entry.entityType}{entry.entityId ? ` #${entry.entityId.slice(0, 10)}` : ""}</p><time className="text-xs text-gray-500">{new Date(entry.createdAt).toLocaleString()}</time></div><p className="mt-1 text-xs text-gray-500">{entry.actorName} ({entry.actorEmail})</p><details className="mt-2 text-xs"><summary className="cursor-pointer">Before / after values</summary><div className="grid gap-2 pt-2 sm:grid-cols-2"><pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-2 dark:bg-black/20">Before: {entry.before === undefined ? "—" : JSON.stringify(entry.before, null, 2)}</pre><pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-gray-50 p-2 dark:bg-black/20">After: {entry.after === undefined ? "—" : JSON.stringify(entry.after, null, 2)}</pre></div></details></article>)}</div>}
    <div className="flex items-center justify-between"><span className="text-xs text-gray-500">{total} records - Page {page}</span><div className="flex gap-2"><Button size="sm" variant="bordered" isDisabled={page <= 1} onPress={() => setPage((v) => Math.max(1, v - 1))}>Previous</Button><Button size="sm" variant="bordered" isDisabled={page * 50 >= total} onPress={() => setPage((v) => v + 1)}>Next</Button></div></div>
  </section>;
}

function AdminOfflineBanner() {
  const [offline, setOffline] = useState(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update(); window.addEventListener("online", update); window.addEventListener("offline", update);
    return () => { window.removeEventListener("online", update); window.removeEventListener("offline", update); };
  }, []);
  if (!offline) return null;
  return <div role="status" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-100"><span><b>You are offline.</b> Changes to orders or payments are not saved while offline.</span><Button size="sm" variant="flat" isLoading={retrying} className="min-h-11" onPress={async () => { setRetrying(true); try { const response = await fetch("/api/admin/config", { cache: "no-store" }); if (!response.ok) throw new Error(); window.location.reload(); } catch { toast.error("Still offline. Check your connection and retry."); } finally { setRetrying(false); } }}>Retry connection</Button></div>;
}

function InstallAdminApp() {
  const [prompt, setPrompt] = useState<Event | null>(null);
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    const standalone = window.matchMedia("(display-mode: standalone)");
    const updateInstalled = () => setInstalled(standalone.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true);
    updateInstalled();
    standalone.addEventListener("change", updateInstalled);
    window.addEventListener("appinstalled", updateInstalled);
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js", { scope: "/admin", updateViaCache: "none" }).catch(() => {});
    const capture = (event: Event) => { event.preventDefault(); setPrompt(event); };
    window.addEventListener("beforeinstallprompt", capture);
    return () => { standalone.removeEventListener("change", updateInstalled); window.removeEventListener("appinstalled", updateInstalled); window.removeEventListener("beforeinstallprompt", capture); };
  }, []);
  if (installed) return null;
  return <Button size="sm" variant="flat" className="min-h-11" onPress={async () => {
    if (prompt && "prompt" in prompt) {
      const installEvent = prompt as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
      await installEvent.prompt(); await installEvent.userChoice; setPrompt(null); return;
    }
    toast("To install, use your browser menu and choose Install app or Add to Home Screen.", { duration: 5000 });
  }}>Install app</Button>;
}

function PushNotificationSetup() {
  const [state, setState] = useState<"loading" | "ready" | "enabled" | "unsupported" | "unconfigured">("loading");
  const [sound, setSound] = useState<"off" | "beep" | "chime">("off");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const savedSound = localStorage.getItem("store-order-sound");
    setSound(savedSound === "beep" || savedSound === "chime" ? savedSound : "off");
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setState("unsupported"); return; }
    fetch("/api/admin/push/key", { cache: "no-store" }).then(async (r) => r.ok ? r.json() : null).then(async (data) => {
      if (!data?.enabled || !data.publicKey) { setState("unconfigured"); return; }
      const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/admin", updateViaCache: "none" });
      const subscription = await registration.pushManager.getSubscription();
      const status = await fetch("/api/admin/push/status", { cache: "no-store" }).then((response) => response.ok ? response.json() : null);
      setState(subscription && status?.subscribed ? "enabled" : "ready");
    }).catch(() => setState("ready"));
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== "store:new-order-push") return;
      try {
        const mode = localStorage.getItem("store-order-sound");
        if (mode !== "beep" && mode !== "chime") return;
        const Audio = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Audio) return;
        const context = new Audio();
        const notes = mode === "chime" ? [660, 880] : [880];
        notes.forEach((frequency, index) => {
          const start = context.currentTime + index * 0.17; const oscillator = context.createOscillator(); const gain = context.createGain();
          oscillator.frequency.value = frequency; gain.gain.setValueAtTime(0.14, start); gain.gain.exponentialRampToValueAtTime(0.001, start + 0.32);
          oscillator.connect(gain); gain.connect(context.destination); oscillator.start(start); oscillator.stop(start + 0.32);
        });
      } catch {}
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, []);
  const decodeKey = (base64: string) => Uint8Array.from(atob(base64.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - base64.length % 4) % 4)), (c) => c.charCodeAt(0));
  async function togglePush() {
    setBusy(true);
    try {
      const keyResponse = await fetch("/api/admin/push/key", { cache: "no-store" }); const keyData = await keyResponse.json();
      if (!keyData.enabled) { setState("unconfigured"); return; }
      const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/admin", updateViaCache: "none" });
      let subscription = await registration.pushManager.getSubscription();
      if (subscription) {
        await fetch("/api/admin/push/subscribe", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }) });
        await subscription.unsubscribe(); setState("ready"); toast.success("Order notifications turned off");
      } else {
        const permission = await Notification.requestPermission();
        if (permission !== "granted") throw new Error("Allow notifications in your phone or browser settings.");
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: decodeKey(keyData.publicKey) });
        const response = await fetch("/api/admin/push/subscribe", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(subscription.toJSON()) });
        if (!response.ok) throw new Error((await response.json()).error || "Could not enable order notifications");
        setState("enabled"); toast.success("Order notifications enabled on this device");
      }
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not update notifications"); }
    finally { setBusy(false); }
  }
  async function testNotification() {
    setBusy(true);
    try {
      const response = await fetch("/api/admin/push/test", { method: "POST", cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not send test notification");
      toast.success("Test notification sent. Check this device.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not send test notification"); }
    finally { setBusy(false); }
  }
  return <div className="flex flex-wrap items-center gap-2">
    {state === "unconfigured" ? <span className="text-xs text-amber-600">Push setup needed - configure VAPID keys</span> : state === "unsupported" ? <span className="text-xs text-slate-500">Push unsupported in this browser</span> : <Button size="sm" variant={state === "enabled" ? "flat" : "bordered"} isLoading={busy} onPress={togglePush} startContent={<FiBell size={14} />}>{state === "enabled" ? "Turn notifications off" : "Enable notifications"}</Button>}
    {state === "enabled" && <Button size="sm" variant="flat" className="min-h-11" isLoading={busy} onPress={testNotification}>Test notification</Button>}
    <label className="flex min-h-11 items-center gap-1.5 text-xs text-gray-500" title="Choose a sound when this admin dashboard is open">Sound<select aria-label="Order alert sound" value={sound} onChange={(e) => { const value = e.target.value as "off" | "beep" | "chime"; setSound(value); localStorage.setItem("store-order-sound", value); }} className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs dark:bg-[#151522]"><option value="off">Off</option><option value="beep">Beep</option><option value="chime">Chime</option></select></label>
  </div>;
}

function MarketingChatSettings({ config, save, saving, onTrackingSaved, onTrackingDirty }: { config: Config; save: (payload: object) => Promise<void>; saving: boolean; onTrackingSaved: () => void; onTrackingDirty: (dirty: boolean) => void }) {
  const chat = config.chatConfig ?? {};
  const [chatEnabled, setChatEnabled] = useState(chat.enabled !== false);
  const [chatError, setChatError] = useState("");

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const waNumber = String(f.get("waNumber") ?? "").replace(/[\s()+-]/g, "");
    const phone = String(f.get("phone") ?? "").replace(/[\s()+-]/g, "");
    setChatError("");
    const validBdPhone = (value: string) => !value || /^(?:01[3-9]\d{8}|8801[3-9]\d{8})$/.test(value);
    if (!validBdPhone(waNumber)) { setChatError("Enter a Bangladesh mobile number (01XXXXXXXXX or 8801XXXXXXXXX)."); toast.error("Enter a Bangladesh mobile number (01XXXXXXXXX or 8801XXXXXXXXX)."); return; }
    if (!validBdPhone(phone)) { setChatError("Enter a valid Bangladesh support phone number."); toast.error("Enter a valid Bangladesh support phone number."); return; }
    const messengerUrl = String(f.get("messengerUrl") ?? "").trim();
    if (messengerUrl) { try { if (new URL(messengerUrl).protocol !== "https:") throw new Error(); } catch { setChatError("Enter a valid HTTPS Messenger URL."); toast.error("Enter a valid HTTPS Messenger URL."); return; } }
    save({
      chatConfig: {
        enabled: chatEnabled,
        whatsapp: { enabled: true, number: waNumber || undefined, template: f.get("waTemplate") || undefined },
        messenger: { enabled: true, url: messengerUrl || undefined },
        phone: phone || undefined,
      },
    });
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <TrackingSettingsTabs onSaved={onTrackingSaved} onDirty={onTrackingDirty} />
      <form onSubmit={submit} className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        {chatError && <p role="alert" className="mb-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">{chatError}</p>}
        <div className="mt-5 pt-5 border-t border-gray-100 dark:border-white/8">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-display font-bold text-gray-900 dark:text-white">Floating Customer Chat Widget</h3>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-slate-300">
              <Switch isSelected={chatEnabled} onValueChange={setChatEnabled} color="primary" />
              {chatEnabled ? "Visible on store" : "Hidden"}
            </label>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input labelPlacement="outside" label="WhatsApp Number" name="waNumber" defaultValue={chat.whatsapp?.number} placeholder="8801712345678" description="Use a Bangladesh mobile number. Find it in WhatsApp Business profile settings." />
            <Input labelPlacement="outside" label="WhatsApp Message Template" name="waTemplate" defaultValue={chat.whatsapp?.template} placeholder="Hello, I want to order..." />
            <Input labelPlacement="outside" type="url" label="Facebook Messenger Page URL" name="messengerUrl" defaultValue={chat.messenger?.url} placeholder="https://m.me/yourpage" description="Copy the page link from your Facebook Page or Meta Business Suite." />
            <Input labelPlacement="outside" type="tel" label="Support Phone Number" name="phone" defaultValue={chat.phone} placeholder="01712345678" description="Use a Bangladesh mobile number customers can call." />
          </div>
        </div>
        <button type="submit" className="mt-6 px-5 h-10 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors">
          {saving ? "Saving..." : "Save Marketing & Chat Settings"}
        </button>
      </form>
    </div>
  );
}

/* ==================== FEATURES ==================== */
function ChangePasswordCard() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changing, setChanging] = useState(false);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (newPassword.length < 8) { toast.error("New password must be at least 8 characters."); return; }
    if (newPassword !== confirmPassword) { toast.error("New password and confirm password do not match."); return; }
    setChanging(true);
    try {
      const response = await fetch("/api/auth/change-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword, newPassword }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not change password.");
      setCurrentPassword(""); setNewPassword(""); setConfirmPassword("");
      toast.success("Password changed. Other devices have been signed out.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not change password."); }
    finally { setChanging(false); }
  }
  return (
    <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
      <h3 className="font-display font-bold text-gray-900 dark:text-white mb-1">Admin Account — Change Password</h3>
      <p className="text-xs text-gray-400 dark:text-slate-500 mb-4">Change the password of the admin/staff account you are signed in with. After changing, all other devices are signed out.</p>
      <form onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Input labelPlacement="outside" type="password" label="Current Password" value={currentPassword} onValueChange={setCurrentPassword} autoComplete="current-password" isRequired />
        <Input labelPlacement="outside" type="password" label="New Password (min 8)" value={newPassword} onValueChange={setNewPassword} autoComplete="new-password" isRequired />
        <Input labelPlacement="outside" type="password" label="Confirm New Password" value={confirmPassword} onValueChange={setConfirmPassword} autoComplete="new-password" isRequired />
        <div className="sm:col-span-3">
          <Button type="submit" color="primary" isLoading={changing} className="min-h-11">Change Password</Button>
        </div>
      </form>
    </div>
  );
}

function FeatureSettings({ config, save, saving }: { config: Config; save: (payload: object) => Promise<void>; saving: boolean }) {
  const flags = config.featureFlags;
  const theme = config.themeSettings ?? {};

  function ToggleRow({ label, description, selected, onChange }: { label: string; description: string; selected: boolean; onChange: (v: boolean) => void }) {
    return (
      <div className="flex items-center justify-between py-2.5 border-b border-gray-100 dark:border-white/6 last:border-0">
        <div>
          <p className="text-sm font-medium text-gray-800 dark:text-slate-200">{label}</p>
          <p className="text-xs text-gray-400 dark:text-slate-500">{description}</p>
        </div>
        <Switch isSelected={selected} onValueChange={onChange} color="primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-5">Store Features</h3>
        <div className="mb-5 rounded-2xl border border-gray-100 dark:border-white/6 p-4">
          <p className="text-sm font-medium text-gray-800 dark:text-slate-200">Attribute / variation selection</p>
          <p className="mt-0.5 text-xs text-gray-400 dark:text-slate-500">Choose where customers pick product options such as size. Product card: options show on the card and product page, as now. Checkout dropdown: options stay hidden before checkout and customers pick them from a dropdown on the checkout form, after their name, number and address.</p>
          <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
            {([
              { value: "card", label: "Product card", hint: "Size/options on card & product page" },
              { value: "checkout", label: "Checkout dropdown", hint: "Hidden before checkout, dropdown at checkout" },
            ] as const).map((option) => {
              const active = (flags.attributeSelection ?? "card") === option.value;
              return (
                <button key={option.value} type="button" onClick={() => save({ featureFlags: { ...flags, attributeSelection: option.value } })}
                  style={{ display: "block", width: "100%", height: "auto", minHeight: "64px", whiteSpace: "normal", lineHeight: 1.35 }}
                  className={`rounded-xl border px-4 py-3 text-left transition ${active ? "border-violet-500 bg-violet-50 dark:bg-violet-500/10 ring-1 ring-violet-500" : "border-gray-200 dark:border-white/10 hover:border-violet-300"}`}>
                  <span className="flex items-center justify-between gap-2 text-sm font-semibold text-gray-800 dark:text-slate-100">{option.label}{active && <span className="text-violet-600">✓</span>}</span>
                  <span className="mt-1 block text-xs font-normal text-gray-400 dark:text-slate-500">{option.hint}</span>
                </button>
              );
            })}
          </div>
        </div>
        <div className="space-y-1">
          <ToggleRow label="Cash on Delivery (COD)" description="Let customers pay cash when their order arrives." selected={flags.cod} onChange={(cod) => save({ featureFlags: { ...flags, cod } })} />
          <ToggleRow label="Product Reviews" description="Allow customers to submit product reviews and ratings." selected={flags.reviews} onChange={(reviews) => save({ featureFlags: { ...flags, reviews } })} />
          <ToggleRow label="Wishlist Feature" description="Enable wishlist saving for customer accounts." selected={flags.wishlist} onChange={(wishlist) => save({ featureFlags: { ...flags, wishlist } })} />
          <ToggleRow label="Coupons & Discount Codes" description="Enable promo code discounts at checkout." selected={flags.coupons} onChange={(coupons) => save({ featureFlags: { ...flags, coupons } })} />
          <ToggleRow label="Add to Cart in product lists" description="ON: lists show the Add to Cart button (current). OFF: lists show only an Order Now button that goes straight to checkout. The single product page always keeps both." selected={flags.addToCart} onChange={(addToCart) => save({ featureFlags: { ...flags, addToCart } })} />
          <ToggleRow label="Email field at checkout" description="ON: customers see a (optional) email field at checkout and receive an order confirmation email when SMTP is configured." selected={flags.checkoutEmail} onChange={(checkoutEmail) => save({ featureFlags: { ...flags, checkoutEmail } })} />
          <ToggleRow label="Bottom quick nav (mobile)" description="ON: mobile visitors see a fixed bottom bar on the home page with Home, Shop, Bag and Profile for one-tap navigation. OFF: hides it." selected={flags.bottomNav} onChange={(bottomNav) => save({ featureFlags: { ...flags, bottomNav } })} />
          <ToggleRow label="Call button on product page" description="Show the call button using the Support Phone Number in Marketing & Chat settings." selected={Boolean(flags.productCallButton)} onChange={(productCallButton) => save({ featureFlags: { ...flags, productCallButton } })} />
          <ToggleRow label="WhatsApp order button on product page" description="Show a WhatsApp order button using the WhatsApp Number in Marketing & Chat settings." selected={Boolean(flags.productWhatsappButton)} onChange={(productWhatsappButton) => save({ featureFlags: { ...flags, productWhatsappButton } })} />
          <ToggleRow label="Treat Facebook traffic as paid ads" description="Display eligible Facebook traffic as Paid in order source details and reports." selected={Boolean(flags.treatFacebookTrafficAsPaid)} onChange={(treatFacebookTrafficAsPaid) => save({ featureFlags: { ...flags, treatFacebookTrafficAsPaid } })} />
          <ToggleRow label="Order IP Rate Limit" description="Protect against repeated automated spam orders." selected={config.enableIpLimit} onChange={(enableIpLimit) => save({ enableIpLimit })} />
        </div>
      </div>

      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-5">Identity & Rate Limiting</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input labelPlacement="outside" label="Store Name" defaultValue={config.storeName} onBlur={(e) => e.target.value !== config.storeName && save({ storeName: e.target.value })} />
          <Input labelPlacement="outside" type="number" label="Cooldown Minutes" defaultValue={String(config.cooldownMinutes)} onBlur={(e) => save({ cooldownMinutes: Number(e.target.value) })} />
        </div>
      </div>

      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-5">Brand & Theme</h3>
        <p className="text-xs text-gray-400 dark:text-slate-500 mb-4">Colors &amp; font apply to the whole store instantly (header, buttons, badges, text).</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="text-xs font-semibold text-gray-500 dark:text-slate-400 block mb-1.5">Primary / Accent Color</label>
            <input
              type="color"
              defaultValue={theme.primaryColor ?? "#4f46e5"}
              onChange={(e) => save({ themeSettings: { ...theme, primaryColor: e.target.value } })}
              className="h-10 w-full rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-white/5 cursor-pointer"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-500 dark:text-slate-400 block mb-1.5">Background Color</label>
            <input
              type="color"
              defaultValue={theme.secondaryColor ?? "#ffffff"}
              onChange={(e) => save({ themeSettings: { ...theme, secondaryColor: e.target.value } })}
              className="h-10 w-full rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-white/5 cursor-pointer"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-gray-500 dark:text-slate-400 block mb-1.5">Font</label>
            <Select
              size="sm"
              aria-label="Font"
              selectedKeys={[theme.font ?? "Plus Jakarta Sans"]}
              onChange={(e) => save({ themeSettings: { ...theme, font: e.target.value } })}
            >
              {["Plus Jakarta Sans", "Outfit", "Arial", "Georgia", "Inter", "Noto Sans Bengali", "Hind Siliguri", "Tiro Bangla"].map((f) => (
                <SelectItem key={f}>{f}</SelectItem>
              ))}
            </Select>
          </div>
        </div>
      </div>

      <ChangePasswordCard />
    </div>
  );
}

/* ==================== HOME LAYOUT ==================== */
type SmallCategory = { id: string; name: string; slug?: string; parentId?: string | null; createdAt?: string; _count?: { products?: number } };

const defaultHomepageCategories: HomepageCategoriesSettings = {
  mode: "automatic",
  defaultProductLimit: 8,
  defaultDisplayStyle: "slider",
  defaultAuto: false,
  defaultLoop: false,
  defaultSeconds: 3,
  defaultPagination: false,
  defaultPerView: { mobile: 2, tablet: 4, desktop: 6 },
  defaultOrder: "alphabetical",
  categories: [],
};

function resolveHomepageCategories(value?: Partial<HomepageCategoriesSettings>): HomepageCategoriesSettings {
  return {
    ...defaultHomepageCategories,
    ...value,
    defaultPerView: { ...defaultHomepageCategories.defaultPerView, ...(value?.defaultPerView ?? {}) },
    categories: value?.categories ?? [],
  };
}

function HomeLayoutSettings({ config, save, saving, token }: { config: Config; save: (payload: object) => Promise<void>; saving: boolean; token: string }) {
  const [cats, setCats] = useState<SmallCategory[]>([]);
  const [homepageCategories, setHomepageCategories] = useState<HomepageCategoriesSettings>(resolveHomepageCategories(config.homePageConfig?.homepageCategories));
  const [homepageCategoriesDirty, setHomepageCategoriesDirty] = useState(false);
  const [draggedCategoryId, setDraggedCategoryId] = useState<string | null>(null);
  const [sections, setSections] = useState<HomeSectionDef[]>(
    config.homePageConfig?.sections?.length
      ? config.homePageConfig.sections
      : []
  );
  const [promos, setPromos] = useState<PromoBannerDef[]>([...Array(2)].map((_, i) => config.homePageConfig?.promoBanners?.[i] ?? {}));
  const [promosDirty, setPromosDirty] = useState(false);
  const [trust, setTrust] = useState<TrustBadgeDef[]>(config.homePageConfig?.trustBadges?.length ? config.homePageConfig.trustBadges : []);
  const [trustDirty, setTrustDirty] = useState(false);
  const [catShow, setCatShow] = useState<CategoryDisplay & { eyebrow?: string; title?: string; accent?: string; countLabel?: string }>(config.homePageConfig?.categories ?? {});
  const [catShowDirty, setCatShowDirty] = useState(false);
  const [popularProducts, setPopularProducts] = useState(config.homePageConfig?.popularProducts ?? {});
  const [popularProductsDirty, setPopularProductsDirty] = useState(false);
  const [testimonials, setTestimonials] = useState(config.homePageConfig?.testimonials ?? {});
  const [testimonialsDirty, setTestimonialsDirty] = useState(false);
  const [footer, setFooter] = useState(config.homePageConfig?.footer ?? {});
  const [footerDirty, setFooterDirty] = useState(false);
  useEffect(() => {
    api("/api/categories", "")
      .then(async (r) => {
        if (r.ok) setCats(await r.json());
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    setPromos([...Array(2)].map((_, i) => config.homePageConfig?.promoBanners?.[i] ?? {}));
    setPromosDirty(false);
  }, [config.homePageConfig?.promoBanners]);

  useEffect(() => {
    setTrust(config.homePageConfig?.trustBadges?.length ? [...config.homePageConfig.trustBadges] : []);
    setTrustDirty(false);
  }, [config.homePageConfig?.trustBadges]);

  useEffect(() => {
    setCatShow(config.homePageConfig?.categories ?? {});
    setCatShowDirty(false);
  }, [config.homePageConfig?.categories]);

  useEffect(() => {
    setPopularProducts(config.homePageConfig?.popularProducts ?? {});
    setPopularProductsDirty(false);
  }, [config.homePageConfig?.popularProducts]);

  useEffect(() => {
    setTestimonials(config.homePageConfig?.testimonials ?? {});
    setTestimonialsDirty(false);
  }, [config.homePageConfig?.testimonials]);


  useEffect(() => {
    setFooter(config.homePageConfig?.footer ?? {});
    setFooterDirty(false);
  }, [config.homePageConfig?.footer]);

  useEffect(() => {
    setHomepageCategories(resolveHomepageCategories(config.homePageConfig?.homepageCategories));
    setHomepageCategoriesDirty(false);
  }, [config.homePageConfig?.homepageCategories]);

  const orderedHomepageCategories = [...cats].sort((a, b) => {
    if (homepageCategories.mode === "automatic") {
      if (homepageCategories.defaultOrder === "newest") return Date.parse(b.createdAt ?? "") - Date.parse(a.createdAt ?? "");
      return a.name.localeCompare(b.name);
    }
    const order = new Map(homepageCategories.categories.map((entry, index) => [entry.categoryId, index]));
    return (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER) || a.name.localeCompare(b.name);
  });

  function updateHomepageCategory(categoryId: string, patch: Partial<HomepageCategoryEntry>) {
    setHomepageCategories((current) => {
      const existing = current.categories.find((entry) => entry.categoryId === categoryId);
      const nextEntry: HomepageCategoryEntry = { categoryId, visible: existing?.visible ?? current.mode === "automatic", ...existing, ...patch };
      return {
        ...current,
        categories: existing
          ? current.categories.map((entry) => entry.categoryId === categoryId ? nextEntry : entry)
          : [...current.categories, nextEntry],
      };
    });
    setHomepageCategoriesDirty(true);
  }

  function changeHomepageMode(mode: "manual" | "automatic") {
    setHomepageCategories((current) => {
      if (mode === "manual") {
        const saved = new Map(current.categories.map((entry) => [entry.categoryId, entry]));
        return {
          ...current,
          mode,
          categories: orderedHomepageCategories.map((category) => saved.get(category.id) ?? { categoryId: category.id, visible: true }),
        };
      }
      return { ...current, mode };
    });
    setHomepageCategoriesDirty(true);
  }

  function moveHomepageCategory(categoryId: string, direction: -1 | 1) {
    const index = orderedHomepageCategories.findIndex((category) => category.id === categoryId);
    const target = orderedHomepageCategories[index + direction];
    if (target) reorderHomepageCategory(categoryId, target.id);
  }

  function reorderHomepageCategory(sourceId: string, targetId: string) {
    if (!sourceId || sourceId === targetId) return;
    const reordered = [...orderedHomepageCategories];
    const from = reordered.findIndex((category) => category.id === sourceId);
    const to = reordered.findIndex((category) => category.id === targetId);
    if (from < 0 || to < 0) return;
    const [moved] = reordered.splice(from, 1);
    reordered.splice(to, 0, moved);
    setHomepageCategories((current) => {
      const entries = new Map(current.categories.map((entry) => [entry.categoryId, entry]));
      const orderedEntries = reordered.map((category) => entries.get(category.id) ?? { categoryId: category.id, visible: true });
      const known = new Set(reordered.map((category) => category.id));
      return { ...current, categories: [...orderedEntries, ...current.categories.filter((entry) => !known.has(entry.categoryId))] };
    });
    setHomepageCategoriesDirty(true);
  }

  async function saveHomepageCategories() {
    const clean: HomepageCategoriesSettings = {
      ...homepageCategories,
      defaultProductLimit: homepageCategories.defaultProductLimit === null
        ? null
        : Math.max(1, Math.min(50, Math.floor(Number(homepageCategories.defaultProductLimit) || 8))),
      defaultSeconds: Math.max(1, Math.min(60, Math.floor(Number(homepageCategories.defaultSeconds) || 3))),
      defaultPerView: {
        mobile: Math.max(1, Math.min(12, Math.floor(Number(homepageCategories.defaultPerView.mobile) || 2))),
        tablet: Math.max(1, Math.min(12, Math.floor(Number(homepageCategories.defaultPerView.tablet) || 4))),
        desktop: Math.max(1, Math.min(12, Math.floor(Number(homepageCategories.defaultPerView.desktop) || 6))),
      },
      categories: homepageCategories.categories.map((entry) => ({
        ...entry,
        productLimit: entry.productLimit === undefined || entry.productLimit === null
          ? entry.productLimit
          : Math.max(1, Math.min(50, Math.floor(Number(entry.productLimit) || 1))),
        seconds: entry.seconds === undefined ? undefined : Math.max(1, Math.min(60, Math.floor(Number(entry.seconds) || 3))),
        perView: entry.perView ? {
          mobile: Math.max(1, Math.min(12, Math.floor(Number(entry.perView.mobile) || 2))),
          tablet: Math.max(1, Math.min(12, Math.floor(Number(entry.perView.tablet) || 4))),
          desktop: Math.max(1, Math.min(12, Math.floor(Number(entry.perView.desktop) || 6))),
        } : undefined,
      })),
    };
    await save({ homePageConfig: { ...(config.homePageConfig ?? {}), homepageCategories: clean } });
    setHomepageCategories(clean);
  }

  function update(id: string, patch: Partial<HomeSectionDef>) {
    setSections((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  function setSectionVisibility(key: "hero" | "categories" | "products" | "collections" | "trust" | "promos" | "announcement", enabled: boolean) {
    const homePageConfig = { ...(config.homePageConfig ?? {}), layout: "catalog" as const, sectionVisibility: { ...(config.homePageConfig?.sectionVisibility ?? {}), [key]: enabled } };
    if (key === "announcement") {
      return save({ homePageConfig, heroBannerConfig: { ...(config.heroBannerConfig ?? {}), announceEnabled: enabled } });
    }
    return save({ homePageConfig });
  }

  function remove(id: string) {
    setSections((prev) => prev.filter((s) => s.id !== id));
  }

  function add() {
    setSections((prev) => [
      ...prev,
      {
        id: `sec-${Date.now()}`,
        title: "",
        categoryIds: [],
        mode: "carousel",
        productLimit: 8,
        auto: true,
        seconds: 3,
        perView: { mobile: 1, tablet: 2, desktop: 4 },
        pagination: false,
        loop: false,
        showViewAll: true,
      },
    ]);
  }

  function submit() {
    for (const s of sections) {
      if (!s.categoryIds.length) return toast.error("Each section needs at least one category");
    }
    save({ homePageConfig: { ...(config.homePageConfig ?? {}), layout: "catalog", sections, promoBanners: promos, trustBadges: trust } });
  }

  function savePromos() {
    const clean = promos.map((p) => ({
      ...p,
      enabled: p.enabled !== false,
      badge: p.badge?.trim() || undefined,
      title: p.title?.trim() || undefined,
      accent: p.accent?.trim() || undefined,
      subtitle: p.subtitle?.trim() || undefined,
      buttonLabel: p.buttonLabel?.trim() || undefined,
      buttonLink: p.buttonLink?.trim() || undefined,
      image: p.image?.trim() || undefined,
    }));
    save({ homePageConfig: { ...(config.homePageConfig ?? {}), promoBanners: clean } });
  }

  function saveTrust() {
    const clean = trust
      .filter((t) => (t.title?.trim() || t.subtitle?.trim()))
      .map((t) => ({
        enabled: t.enabled !== false,
        icon: t.icon?.trim() || undefined,
        title: t.title?.trim() || undefined,
        subtitle: t.subtitle?.trim() || undefined,
      }));
    save({ homePageConfig: { ...(config.homePageConfig ?? {}), trustBadges: clean.length ? clean : undefined } });
  }

  function saveCatShow() {
    const mode: CategoryDisplay["mode"] = catShow.mode === "carousel" || catShow.mode === "loop" ? catShow.mode : "grid";
    const selectionMode = catShow.selectionMode ?? (catShow.categoryIds ? "manual" : "automatic");
    const clean: typeof catShow = { mode, selectionMode };
    clean.maxCategories = Math.max(1, Math.min(50, Math.floor(Number(catShow.maxCategories) || 8)));
    clean.categoryIds = selectionMode === "manual" ? (catShow.categoryIds ?? []) : undefined;
    clean.eyebrow = catShow.eyebrow?.trim() || undefined;
    clean.title = catShow.title?.trim() || undefined;
    clean.accent = catShow.accent?.trim() || undefined;
    clean.countLabel = catShow.countLabel?.trim() || undefined;
    if (mode !== "grid") {
      clean.seconds = Math.min(60, Math.max(1, Math.round(Number(catShow.seconds) || 3)));
      clean.perView = {
        mobile: Math.min(4, Math.max(1, Number(catShow.perView?.mobile) || 2)),
        tablet: Math.min(5, Math.max(1, Number(catShow.perView?.tablet) || 4)),
        desktop: Math.min(6, Math.max(1, Number(catShow.perView?.desktop) || 6)),
      };
      clean.auto = mode === "loop" ? true : Boolean(catShow.auto);
      clean.loop = mode === "loop" ? true : Boolean(catShow.loop);
      clean.pagination = Boolean(catShow.pagination);
    }
    save({ homePageConfig: { ...(config.homePageConfig ?? {}), categories: clean } });
  }

  function savePopularProducts() {
    save({
      homePageConfig: {
        ...(config.homePageConfig ?? {}),
        popularProducts: {
          eyebrow: popularProducts.eyebrow?.trim() || undefined,
          title: popularProducts.title?.trim() || undefined,
          limit: Math.max(1, Math.min(50, Math.floor(Number(popularProducts.limit) || 8))),
          mode: popularProducts.mode === "grid" ? "grid" : "slider",
          auto: popularProducts.auto !== false,
        },
      },
    });
  }

  function saveTestimonials() {
    const items = (testimonials.items ?? [])
      .filter((t) => (t.name?.trim() || t.quote?.trim()))
      .map((t) => ({
        init: t.init?.trim() || undefined,
        image: t.image?.trim() || undefined,
        name: t.name?.trim() || undefined,
        role: t.role?.trim() || undefined,
        quote: t.quote?.trim() || undefined,
        rating: Math.max(1, Math.min(5, Number(t.rating) || 5)),
      }));
    save({
      homePageConfig: {
        ...(config.homePageConfig ?? {}),
        testimonials: {
          enabled: testimonials.enabled !== false,
          eyebrow: testimonials.eyebrow?.trim() || undefined,
          title: testimonials.title?.trim() || undefined,
          accent: testimonials.accent?.trim() || undefined,
          subtitle: testimonials.subtitle?.trim() || undefined,
          items: items.length ? items : undefined,
        },
      },
    });
  }

  async function uploadTestimonialImage(index: number, file: File) {
    const form = new FormData();
    form.append("image", file);
    try {
      const response = await fetch(apiUrl + "/api/admin/upload", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setTestimonials((t) => ({ ...t, items: (t.items ?? []).map((x, xi) => (xi === index ? { ...x, image: data.url } : x)) }));
      setTestimonialsDirty(true);
      toast.success("Photo uploaded");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Photo upload failed");
    }
  }

  function saveFooter() {
    const links = (footer.links ?? [])
      .filter((l) => l.label?.trim())
      .map((l) => ({ label: l.label?.trim() || undefined, url: l.url?.trim() || undefined }));
    const manualCats = (footer.categories ?? [])
      .filter((c) => c.label?.trim())
      .map((c) => ({ label: c.label?.trim() || undefined, url: c.url?.trim() || undefined }));
    const soc = footer.social ?? {};
    const social = {
      facebook: soc.facebook?.trim() || undefined,
      youtube: soc.youtube?.trim() || undefined,
      instagram: soc.instagram?.trim() || undefined,
      whatsapp: soc.whatsapp?.trim() || undefined,
      phone: soc.phone?.trim() || undefined,
    };
    const ct = footer.contact ?? {};
    const contact = {
      address: ct.address?.trim() || undefined,
      phone: ct.phone?.trim() || undefined,
      email: ct.email?.trim() || undefined,
    };
    const hasSocial = Object.values(social).some(Boolean);
    const hasContact = Object.values(contact).some(Boolean);
    save({
      homePageConfig: {
        ...(config.homePageConfig ?? {}),
        footer: {
          enabled: footer.enabled !== false,
          brand: footer.brand?.trim() || undefined,
          logo: footer.logo?.trim() || undefined,
          slogan: footer.slogan?.trim() || undefined,
          social: hasSocial ? social : undefined,
          showCategories: footer.showCategories !== false,
          categoryTitle: footer.categoryTitle?.trim() || undefined,
          categoryLimit: Math.min(20, Math.max(1, Number(footer.categoryLimit) || 6)),
          categories: manualCats.length ? manualCats : undefined,
          contactTitle: footer.contactTitle?.trim() || undefined,
          contact: hasContact ? contact : undefined,
          copyright: footer.copyright?.trim() || undefined,
          credit: footer.credit?.trim() || undefined,
          links: links.length ? links : undefined,
        },
      },
    });
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <section className="admin-homepage-settings overflow-hidden rounded-2xl border border-primary/15 bg-white shadow-sm dark:bg-white/4">
        <div className="border-b border-gray-100 p-5 dark:border-white/10 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-bold text-gray-900 dark:text-white">Homepage Settings</h2>
              <p className="mt-1 max-w-2xl text-sm text-gray-500 dark:text-slate-400">Control which categories appear and how their products are displayed.</p>
            </div>
            {homepageCategoriesDirty && <button type="button" onClick={saveHomepageCategories} disabled={saving} className="h-10 rounded-xl bg-primary px-5 text-sm font-bold text-white shadow-sm transition hover:bg-primary-dark disabled:opacity-60">{saving ? "Saving..." : "Save changes"}</button>}
          </div>
          <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {([ ["manual", "Manual setup", "Choose categories, order and display for each one."], ["automatic", "Automatic setup", "Show every category that has active products. New categories join automatically."] ] as const).map(([mode, title, description]) => (
              <button key={mode} type="button" onClick={() => changeHomepageMode(mode)} aria-pressed={homepageCategories.mode === mode} className={`homepage-mode-card rounded-xl border p-4 text-left transition ${homepageCategories.mode === mode ? "border-primary bg-primary/5 ring-1 ring-primary/20" : "border-gray-200 hover:border-primary/40 dark:border-white/10"}`}>
                <span className="homepage-mode-card-content">
                  <span className={`homepage-mode-radio ${homepageCategories.mode === mode ? "is-selected" : ""}`} aria-hidden="true" />
                  <span className="homepage-mode-copy"><span className="homepage-mode-title">{title}</span><span className="homepage-mode-description">{description}</span></span>
                </span>
              </button>
            ))}
          </div>
        </div>

        {homepageCategories.mode === "automatic" && (
          <details className="homepage-settings-details border-b border-gray-100 p-5 dark:border-white/10 sm:px-6">
            <summary><span>Automatic defaults</span><span className="homepage-settings-summary-value">{homepageCategories.defaultProductLimit === null ? "All products" : `${homepageCategories.defaultProductLimit} products`} - {homepageCategories.defaultDisplayStyle} - {homepageCategories.defaultOrder === "alphabetical" ? "A-Z" : "Newest first"}</span></summary>
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <Input labelPlacement="outside" type="number" min={1} max={50} label="Default products per category" value={String(homepageCategories.defaultProductLimit ?? 8)} isDisabled={homepageCategories.defaultProductLimit === null} onValueChange={(value) => { setHomepageCategories((current) => ({ ...current, defaultProductLimit: Math.max(1, Math.min(50, Math.floor(Number(value) || 1))) })); setHomepageCategoriesDirty(true); }} />
              <Switch className="mt-2" size="sm" isSelected={homepageCategories.defaultProductLimit === null} onValueChange={(unlimited) => { setHomepageCategories((current) => ({ ...current, defaultProductLimit: unlimited ? null : 8 })); setHomepageCategoriesDirty(true); }} color="primary">Show all products</Switch>
            </div>
            <Select label="Default display mode" selectedKeys={[homepageCategories.defaultDisplayStyle]} onSelectionChange={(keys) => { const value = Array.from(keys as Set<string>)[0]; if (value === "grid" || value === "slider" || value === "loop") { setHomepageCategories((current) => ({ ...current, defaultDisplayStyle: value, ...(value === "loop" ? { defaultAuto: true, defaultLoop: true } : {}) })); setHomepageCategoriesDirty(true); } }}>
              <SelectItem key="grid">Grid</SelectItem><SelectItem key="slider">Slider</SelectItem><SelectItem key="loop">Loop auto-sliding carousel</SelectItem>
            </Select>
            <Select label="Default category order" selectedKeys={[homepageCategories.defaultOrder]} onSelectionChange={(keys) => { const value = Array.from(keys as Set<string>)[0]; if (value === "alphabetical" || value === "newest") { setHomepageCategories((current) => ({ ...current, defaultOrder: value })); setHomepageCategoriesDirty(true); } }}>
              <SelectItem key="alphabetical">Name (A–Z)</SelectItem><SelectItem key="newest">Newest categories first</SelectItem>
            </Select>
          </div>
          {homepageCategories.defaultDisplayStyle !== "grid" && <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-4">
            <Input labelPlacement="outside" type="number" min={1} max={60} label="Auto-slide seconds" value={String(homepageCategories.defaultSeconds)} onValueChange={(value) => { setHomepageCategories((current) => ({ ...current, defaultSeconds: Math.max(1, Math.min(60, Math.floor(Number(value) || 3))) })); setHomepageCategoriesDirty(true); }} />
            {(["mobile", "tablet", "desktop"] as const).map((device) => <Input labelPlacement="outside" key={device} type="number" min={1} max={12} label={`Per view — ${device}`} value={String(homepageCategories.defaultPerView[device])} onValueChange={(value) => { setHomepageCategories((current) => ({ ...current, defaultPerView: { ...current.defaultPerView, [device]: Math.max(1, Math.min(12, Math.floor(Number(value) || 1))) } })); setHomepageCategoriesDirty(true); }} />)}
            <div className="flex flex-wrap items-center gap-4 sm:col-span-4">
              {homepageCategories.defaultDisplayStyle === "slider" && <Switch isSelected={homepageCategories.defaultAuto} onValueChange={(value) => { setHomepageCategories((current) => ({ ...current, defaultAuto: value })); setHomepageCategoriesDirty(true); }} color="primary">Auto-slide</Switch>}
              {homepageCategories.defaultDisplayStyle === "slider" && <Switch isSelected={homepageCategories.defaultLoop} onValueChange={(value) => { setHomepageCategories((current) => ({ ...current, defaultLoop: value })); setHomepageCategoriesDirty(true); }} color="primary">Loop</Switch>}
              <Switch isSelected={homepageCategories.defaultPagination} onValueChange={(value) => { setHomepageCategories((current) => ({ ...current, defaultPagination: value })); setHomepageCategoriesDirty(true); }} color="primary">Pagination dots</Switch>
            </div>
          </div>}
          </details>
        )}

        <div className="p-5 sm:p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-gray-900 dark:text-white">Categories</h3>
              <p className="text-xs text-gray-500 dark:text-slate-400">{homepageCategories.mode === "manual" ? "Turn categories on or off. Drag a row or use the arrows to change its position." : "Only categories with active products appear. You can hide individual categories below."}</p>
            </div>
            <span className="rounded-full bg-primary/5 px-3 py-1 text-xs font-semibold text-primary">
              {orderedHomepageCategories.filter((category) => (homepageCategories.categories.find((entry) => entry.categoryId === category.id)?.visible ?? homepageCategories.mode === "automatic") && (category._count?.products ?? 0) > 0).length} categories visible
            </span>
          </div>
          {orderedHomepageCategories.length === 0 ? (
            <p className="rounded-xl bg-gray-50 p-5 text-center text-sm text-gray-500 dark:bg-white/5 dark:text-slate-400">No categories yet. Add a category and products first.</p>
          ) : (
            <div className="space-y-2">
              {orderedHomepageCategories.map((category, index) => {
                const entry = homepageCategories.categories.find((item) => item.categoryId === category.id);
                const visible = entry?.visible ?? homepageCategories.mode === "automatic";
                const limit = homepageCategories.mode === "automatic" || entry?.productLimit === undefined ? homepageCategories.defaultProductLimit : entry.productLimit;
                const style = homepageCategories.mode === "automatic" ? homepageCategories.defaultDisplayStyle : entry?.displayStyle ?? homepageCategories.defaultDisplayStyle;
                const auto = style === "loop" || (homepageCategories.mode === "automatic" ? homepageCategories.defaultAuto : entry?.auto ?? homepageCategories.defaultAuto);
                const loop = style === "loop" || (homepageCategories.mode === "automatic" ? homepageCategories.defaultLoop : entry?.loop ?? homepageCategories.defaultLoop);
                const seconds = homepageCategories.mode === "automatic" ? homepageCategories.defaultSeconds : entry?.seconds ?? homepageCategories.defaultSeconds;
                const pagination = homepageCategories.mode === "automatic" ? homepageCategories.defaultPagination : entry?.pagination ?? homepageCategories.defaultPagination;
                const perView = homepageCategories.mode === "automatic" ? homepageCategories.defaultPerView : { ...homepageCategories.defaultPerView, ...(entry?.perView ?? {}) };
                return (
                  <div key={category.id} draggable={homepageCategories.mode === "manual"} onDragStart={() => setDraggedCategoryId(category.id)} onDragOver={(event) => { if (homepageCategories.mode === "manual") event.preventDefault(); }} onDrop={(event) => { event.preventDefault(); if (draggedCategoryId) reorderHomepageCategory(draggedCategoryId, category.id); setDraggedCategoryId(null); }} onDragEnd={() => setDraggedCategoryId(null)} className={`rounded-xl border p-3 transition sm:p-4 ${visible ? "border-gray-200 dark:border-white/10" : "border-dashed border-gray-200 opacity-70 dark:border-white/10"} ${draggedCategoryId === category.id ? "opacity-40" : ""}`}>
                    <div className="flex flex-wrap items-center gap-3">
                      {homepageCategories.mode === "manual" && <span aria-hidden="true" className="hidden cursor-grab text-gray-400 sm:inline">⠿</span>}
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-gray-900 dark:text-white">{category.name}</p>
                        <p className="text-xs text-gray-500 dark:text-slate-400">{category._count?.products ?? 0} active products{homepageCategories.mode === "automatic" && (category._count?.products ?? 0) === 0 ? " - hidden until products are added" : ""}</p>
                      </div>
                      <Switch size="sm" isSelected={visible} onValueChange={(checked) => updateHomepageCategory(category.id, { visible: checked })} color="primary">Show</Switch>
                      {homepageCategories.mode === "manual" && <div className="flex gap-1"><button type="button" aria-label={`Move ${category.name} up`} disabled={index === 0} onClick={() => moveHomepageCategory(category.id, -1)} className="grid h-8 w-8 place-items-center rounded-lg border text-gray-600 disabled:opacity-30 dark:border-white/10 dark:text-slate-300"><FiArrowUp /></button><button type="button" aria-label={`Move ${category.name} down`} disabled={index === orderedHomepageCategories.length - 1} onClick={() => moveHomepageCategory(category.id, 1)} className="grid h-8 w-8 place-items-center rounded-lg border text-gray-600 disabled:opacity-30 dark:border-white/10 dark:text-slate-300"><FiArrowDown /></button></div>}
                    </div>
                    {homepageCategories.mode === "manual" && <details className="homepage-category-details mt-3 border-t border-gray-100 pt-3 dark:border-white/10">
                      <summary>Section settings</summary>
                      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div>
                        <Input labelPlacement="outside" type="number" min={1} max={50} label="Products to show" value={String(limit ?? homepageCategories.defaultProductLimit ?? 8)} isDisabled={limit === null} onValueChange={(value) => updateHomepageCategory(category.id, { productLimit: Math.max(1, Math.min(50, Math.floor(Number(value) || 1))) })} />
                        <div className="mt-2 flex flex-wrap items-center gap-3">
                          <Switch size="sm" isSelected={limit === null} onValueChange={(unlimited) => updateHomepageCategory(category.id, { productLimit: unlimited ? null : homepageCategories.defaultProductLimit ?? 8 })} color="primary">Show all</Switch>
                          {entry?.productLimit !== undefined && <button type="button" onClick={() => updateHomepageCategory(category.id, { productLimit: undefined })} className="text-xs font-semibold text-primary hover:underline">Use default</button>}
                        </div>
                      </div>
                      <Select label="Display mode" selectedKeys={[style]} onSelectionChange={(keys) => { const value = Array.from(keys as Set<string>)[0]; if (value === "grid" || value === "slider" || value === "loop") updateHomepageCategory(category.id, { displayStyle: value, ...(value === "loop" ? { auto: true, loop: true } : {}) }); }}>
                        <SelectItem key="grid">Grid</SelectItem><SelectItem key="slider">Slider</SelectItem><SelectItem key="loop">Loop auto-sliding carousel</SelectItem>
                      </Select>
                      {style !== "grid" && <>
                        <Input labelPlacement="outside" type="number" min={1} max={60} label="Auto-slide seconds" value={String(seconds)} onValueChange={(value) => updateHomepageCategory(category.id, { seconds: Math.max(1, Math.min(60, Math.floor(Number(value) || 3))) })} />
                        {(["mobile", "tablet", "desktop"] as const).map((device) => <Input labelPlacement="outside" key={device} type="number" min={1} max={12} label={`Per view — ${device}`} value={String(perView[device])} onValueChange={(value) => updateHomepageCategory(category.id, { perView: { ...perView, [device]: Math.max(1, Math.min(12, Math.floor(Number(value) || 1))) } })} />)}
                        <div className="flex flex-wrap items-center gap-4 sm:col-span-2">
                          {style === "slider" && <Switch size="sm" isSelected={auto} onValueChange={(value) => updateHomepageCategory(category.id, { auto: value })} color="primary">Auto-slide</Switch>}
                          {style === "slider" && <Switch size="sm" isSelected={loop} onValueChange={(value) => updateHomepageCategory(category.id, { loop: value })} color="primary">Loop</Switch>}
                          <Switch size="sm" isSelected={pagination} onValueChange={(value) => updateHomepageCategory(category.id, { pagination: value })} color="primary">Pagination dots</Switch>
                        </div>
                      </>}
                      {(entry?.displayStyle !== undefined || entry?.auto !== undefined || entry?.loop !== undefined || entry?.seconds !== undefined || entry?.pagination !== undefined || entry?.perView !== undefined) && <button type="button" onClick={() => updateHomepageCategory(category.id, { displayStyle: undefined, auto: undefined, loop: undefined, seconds: undefined, pagination: undefined, perView: undefined })} className="text-left text-xs font-semibold text-primary hover:underline sm:col-span-2">Use automatic defaults</button>}
                      </div>
                    </details>}
                  </div>
                );
              })}
            </div>
          )}
          <p className="mt-3 rounded-lg bg-slate-50 p-3 text-xs text-slate-500 dark:bg-white/5 dark:text-slate-400">Preview: {homepageCategories.mode === "automatic" ? "active categories with products" : "shown categories in the order above"} - {homepageCategories.defaultProductLimit === null ? "all products" : `up to ${homepageCategories.defaultProductLimit} products by default`} - {homepageCategories.defaultDisplayStyle}</p>
          {homepageCategoriesDirty && <div className="mt-4 flex justify-end"><button type="button" onClick={saveHomepageCategories} disabled={saving} className="h-10 rounded-xl bg-primary px-5 text-sm font-bold text-white shadow-sm transition hover:bg-primary-dark disabled:opacity-60">{saving ? "Saving..." : "Save changes"}</button></div>}
        </div>
        <details className="border-t border-gray-100 dark:border-white/10">
          <summary className="cursor-pointer px-5 py-4 text-sm font-semibold text-gray-800 dark:text-slate-200">Popular products section</summary>
          <div className="space-y-4 px-5 pb-5 sm:px-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input labelPlacement="outside" label="Eyebrow" placeholder="উপরে ছোট টেক্সট" value={popularProducts.eyebrow ?? ""} onValueChange={(value) => { setPopularProducts((current) => ({ ...current, eyebrow: value })); setPopularProductsDirty(true); }} />
              <Input labelPlacement="outside" label="Heading" placeholder="পপুলার প্রোডাক্ট সেকশন শিরোনাম" value={popularProducts.title ?? ""} onValueChange={(value) => { setPopularProducts((current) => ({ ...current, title: value })); setPopularProductsDirty(true); }} />
              <Input labelPlacement="outside" type="number" label="Products to show" min={1} max={50} value={String(popularProducts.limit ?? 8)} onValueChange={(value) => { setPopularProducts((current) => ({ ...current, limit: Math.max(1, Math.min(50, Math.floor(Number(value) || 1))) })); setPopularProductsDirty(true); }} />
              <Select label="Display style" selectedKeys={[popularProducts.mode ?? "slider"]} onSelectionChange={(keys) => { const mode = Array.from(keys as Set<string>)[0]; if (mode === "slider" || mode === "grid") { setPopularProducts((current) => ({ ...current, mode })); setPopularProductsDirty(true); } }}>
                <SelectItem key="slider">Slider</SelectItem><SelectItem key="grid">Grid</SelectItem>
              </Select>
            </div>
            {popularProducts.mode !== "grid" && <Switch isSelected={popularProducts.auto !== false} onValueChange={(auto) => { setPopularProducts((current) => ({ ...current, auto })); setPopularProductsDirty(true); }} color="primary">Auto-slide</Switch>}
            {popularProductsDirty && <div className="flex justify-end"><button type="button" onClick={savePopularProducts} disabled={saving} className="h-10 rounded-xl bg-primary px-5 text-sm font-bold text-white shadow-sm transition hover:bg-primary-dark disabled:opacity-60">{saving ? "Saving..." : "Save changes"}</button></div>}
          </div>
        </details>
        <details open className="border-t border-gray-100 dark:border-white/10">
          <summary className="cursor-pointer px-5 py-4 text-sm font-semibold text-gray-800 dark:text-slate-200">Home page category section: choose categories and layout</summary>
          <div className="px-5 pb-5 sm:px-6">

      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-gray-900 dark:text-white">Shop by Category</h3>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-1">
              Choose which categories or sub-categories appear in the home page &quot;Shop by Category&quot; section. Changes apply after saving.
            </p>
          </div>
          {catShowDirty && (
            <button
              type="button"
              onClick={saveCatShow}
              disabled={saving}
              className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all disabled:opacity-60"
            >
              {saving ? <FiUpload className="animate-pulse" /> : <FiCheck />} Save Showcase
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Select
            label="How should categories be added?"
            selectedKeys={[catShow.selectionMode ?? (catShow.categoryIds ? "manual" : "automatic")]}
            onSelectionChange={(keys) => {
              const selectionMode = Array.from(keys as Set<string>)[0];
              if (selectionMode === "automatic" || selectionMode === "manual") {
                setCatShow((current) => ({ ...current, selectionMode, ...(selectionMode === "manual" && !current.categoryIds ? { categoryIds: [] } : {}) }));
                setCatShowDirty(true);
              }
            }}
            className="sm:col-span-3"
          >
            <SelectItem key="automatic">Automatic — include all categories and new ones</SelectItem>
            <SelectItem key="manual">Manual — choose which categories to show</SelectItem>
          </Select>
          {(catShow.selectionMode ?? (catShow.categoryIds ? "manual" : "automatic")) === "manual" && <Select
            label="Choose categories and sub-categories"
            aria-label="Choose categories and sub-categories for the home page category section"
            selectionMode="multiple"
            selectedKeys={new Set(catShow.categoryIds ?? [])}
            onSelectionChange={(keys) => {
              const ids = Array.from(keys as Set<string>);
              setCatShow((current) => ({ ...current, categoryIds: ids }));
              setCatShowDirty(true);
            }}
            description="Each option shows the number of active products in it."
            className="sm:col-span-3"
          >
            {cats.map((category) => (
              <SelectItem key={category.id} textValue={category.name}>
                <span className="flex w-full items-center justify-between gap-3">
                  <span className="truncate">{category.parentId ? `↳ ${category.name} (sub-category)` : category.name}</span>
                  <span className="shrink-0 text-xs text-gray-500">{category._count?.products ?? 0} products</span>
                </span>
              </SelectItem>
            ))}
          </Select>}
          <Input labelPlacement="outside" type="number" label="Categories to show on home page" min={1} max={50} value={String(catShow.maxCategories ?? 8)} onValueChange={(v) => { setCatShow((s) => ({ ...s, maxCategories: Math.max(1, Math.min(50, Math.floor(Number(v) || 1))) })); setCatShowDirty(true); }} />
          <Input labelPlacement="outside" label="Eyebrow" placeholder="SHOP BY CATEGORY" value={catShow.eyebrow ?? ""} onValueChange={(v) => { setCatShow((s) => ({ ...s, eyebrow: v })); setCatShowDirty(true); }} />
          <Input labelPlacement="outside" label="Title" placeholder="Curated collections," value={catShow.title ?? ""} onValueChange={(v) => { setCatShow((s) => ({ ...s, title: v })); setCatShowDirty(true); }} />
          <Input labelPlacement="outside" label="Accent (highlighted)" placeholder="organized for you." value={catShow.accent ?? ""} onValueChange={(v) => { setCatShow((s) => ({ ...s, accent: v })); setCatShowDirty(true); }} />
          <Select
            label="Display mode"
            selectedKeys={[catShow.mode ?? "grid"]}
            onSelectionChange={(keys) => { setCatShow((s) => ({ ...s, mode: (Array.from(keys as Set<string>)[0] as CategoryDisplay["mode"]) ?? "grid" })); setCatShowDirty(true); }}
          >
            <SelectItem key="grid">Grid — static cards</SelectItem>
            <SelectItem key="carousel">Carousel — swipeable</SelectItem>
            <SelectItem key="loop">Loop — auto-sliding carousel</SelectItem>
          </Select>
          {(catShow.mode === "carousel" || catShow.mode === "loop") && (
            <Input labelPlacement="outside"
              type="number"
              label="Auto-slide seconds"
              min={1}
              max={60}
              value={String(catShow.seconds ?? 3)}
              onValueChange={(v) => { setCatShow((s) => ({ ...s, seconds: Math.max(1, Math.min(60, Number(v) || 3)) })); setCatShowDirty(true); }}
            />
          )}
        </div>
        {(catShow.mode === "carousel" || catShow.mode === "loop") && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Input labelPlacement="outside"
              type="number"
              label="Per view — mobile"
              min={1}
              max={4}
              value={String(catShow.perView?.mobile ?? 2)}
              onValueChange={(v) => { setCatShow((s) => ({ ...s, perView: { ...(s.perView ?? { mobile: 2, tablet: 4, desktop: 6 }), mobile: Number(v) || 2 } })); setCatShowDirty(true); }}
            />
            <Input labelPlacement="outside"
              type="number"
              label="Per view — tablet"
              min={1}
              max={5}
              value={String(catShow.perView?.tablet ?? 4)}
              onValueChange={(v) => { setCatShow((s) => ({ ...s, perView: { ...(s.perView ?? { mobile: 2, tablet: 4, desktop: 6 }), tablet: Number(v) || 4 } })); setCatShowDirty(true); }}
            />
            <Input labelPlacement="outside"
              type="number"
              label="Per view — desktop"
              min={1}
              max={6}
              value={String(catShow.perView?.desktop ?? 6)}
              onValueChange={(v) => { setCatShow((s) => ({ ...s, perView: { ...(s.perView ?? { mobile: 2, tablet: 4, desktop: 6 }), desktop: Number(v) || 6 } })); setCatShowDirty(true); }}
            />
          </div>
        )}
        {catShow.mode === "carousel" && (
          <div className="flex flex-wrap items-center gap-6">
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-slate-300">
              <Switch isSelected={catShow.auto ?? false} onValueChange={(v) => { setCatShow((s) => ({ ...s, auto: v })); setCatShowDirty(true); }} color="primary" />
              Auto-slide
            </label>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-slate-300">
              <Switch isSelected={catShow.loop ?? false} onValueChange={(v) => { setCatShow((s) => ({ ...s, loop: v })); setCatShowDirty(true); }} color="primary" />
              Loop
            </label>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-slate-300">
              <Switch isSelected={catShow.pagination ?? false} onValueChange={(v) => { setCatShow((s) => ({ ...s, pagination: v })); setCatShowDirty(true); }} color="primary" />
              Dots
            </label>
          </div>
        )}
      </div>

          </div>
        </details>
      </section>

      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-slate-200 mb-1">Default home page style</p>
            <p className="text-xs text-gray-400 dark:text-slate-500">
              Customers will see this layout on the home page and the /shop page. You can switch any time.
            </p>
          </div>
          <button
            type="button"
            onClick={() => save({ homePageConfig: { ...(config.homePageConfig ?? {}), layout: "catalog" } })}
            disabled={saving}
            className="flex items-center gap-2 px-4 h-9 bg-primary text-white text-sm font-bold rounded-xl hover:bg-primary-dark transition-all disabled:opacity-60 shadow-sm"
          >
            {saving ? "Saving..." : "Save Layout"}
          </button>
        </div>
        <div className="space-y-3">
          <p className="text-sm font-semibold text-gray-800 dark:text-slate-200">Show or hide home page sections</p>
          {([ ["hero", "Hero banner"], ["categories", "Categories"], ["products", "Popular products"], ["collections", "Category collections"], ["trust", "Trust badges"], ["promos", "Promo banners"], ["announcement", "Top announcement bar"] ] as const).map(([key, label]) => (
            <label key={key} className="flex items-center justify-between gap-4 rounded-xl border border-gray-100 dark:border-white/10 px-4 py-3 text-sm text-gray-700 dark:text-slate-200">
              {label}
              <Switch
                isSelected={config.homePageConfig?.sectionVisibility?.[key] ?? (key === "announcement" ? config.heroBannerConfig?.announceEnabled ?? false : true)}
                isDisabled={saving}
                onValueChange={(value) => setSectionVisibility(key, value)}
              />
            </label>
          ))}
        </div>
      </div>
      {/* PROMO BANNERS */}
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-gray-900 dark:text-white">Promo Banners</h3>
            <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">
              The two small offer banners on the Catalog layout home page.
            </p>
          </div>
          {promosDirty && (
            <button
              type="button"
              onClick={savePromos}
              disabled={saving}
              className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all disabled:opacity-60"
            >
              {saving ? <FiUpload className="animate-pulse" /> : <FiCheck />} Save Promo Banners
            </button>
          )}
        </div>
        {promos.map((p, i) => (
          <div key={i} className="rounded-xl border border-gray-100 dark:border-white/6 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <span className="text-xs font-bold uppercase tracking-wide text-gray-400">Banner {i + 1}</span>
                <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-slate-300">
                  <Switch isSelected={p.enabled !== false} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, enabled: v } : b))); setPromosDirty(true); }} color="primary" />
                  Show
                </label>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input labelPlacement="outside" label="Badge" placeholder="ছোট ব্যাজ টেক্সট" value={p.badge ?? ""} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, badge: v } : b))); setPromosDirty(true); }} />
              <Input labelPlacement="outside" label="Accent (highlighted text)" placeholder="হাইলাইট করা অংশ" value={p.accent ?? ""} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, accent: v } : b))); setPromosDirty(true); }} />
              <Input labelPlacement="outside" label="Title" placeholder="প্রধান শিরোনাম" value={p.title ?? ""} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, title: v } : b))); setPromosDirty(true); }} className="sm:col-span-2" />
              <Input labelPlacement="outside" label="Subtitle" placeholder="ছোট বিবরণ লিখুন" value={p.subtitle ?? ""} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, subtitle: v } : b))); setPromosDirty(true); }} className="sm:col-span-2" />
              <Input labelPlacement="outside" label="Button label" placeholder="বাটনের লেখা" value={p.buttonLabel ?? ""} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, buttonLabel: v } : b))); setPromosDirty(true); }} />
              <Input labelPlacement="outside" label="Button link" placeholder="#shop" value={p.buttonLink ?? ""} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, buttonLink: v } : b))); setPromosDirty(true); }} />
              <Input labelPlacement="outside" label="Image URL" placeholder="https://..." value={p.image ?? ""} onValueChange={(v) => { setPromos((prev) => prev.map((b, bi) => (bi === i ? { ...b, image: v } : b))); setPromosDirty(true); }} className="sm:col-span-2" />
              {p.image && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={p.image} alt="" className="h-24 w-36 object-cover rounded-lg border border-gray-100" />
              )}
            </div>
          </div>
        ))}
      </div>

      {/* TRUST BADGES */}
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-gray-900 dark:text-white">Trust Badges</h3>
            <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">
              The 4 trust badge strip on the Catalog home. Click &quot;Add Badge&quot; to create new badges.
            </p>
          </div>
          {trustDirty && (
            <button
              type="button"
              onClick={saveTrust}
              disabled={saving}
              className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all disabled:opacity-60"
            >
              {saving ? <FiUpload className="animate-pulse" /> : <FiCheck />} Save Trust Badges
            </button>
          )}
        </div>
        {trust.map((t, i) => (
          <div key={i} className="rounded-xl border border-gray-100 dark:border-white/6 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="text-xs font-bold uppercase tracking-wide text-gray-400">Badge {i + 1}</span>
                <label className="flex items-center gap-2 text-sm text-gray-600 dark:text-slate-300">
                  <Switch isSelected={t.enabled !== false} onValueChange={(v) => { setTrust((prev) => prev.map((b, bi) => (bi === i ? { ...b, enabled: v } : b))); setTrustDirty(true); }} color="primary" />
                  Show
                </label>
              </div>
              <button type="button" onClick={() => { setTrust((prev) => prev.filter((_, bi) => bi !== i)); setTrustDirty(true); }} className="text-xs text-red-500 font-semibold hover:underline">Remove</button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Select
                label="Icon"
                selectedKeys={[t.icon || "shield"]}
                onSelectionChange={(keys) => { setTrust((prev) => prev.map((b, bi) => (bi === i ? { ...b, icon: Array.from(keys as Set<string>)[0] } : b))); setTrustDirty(true); }}
              >
                <SelectItem key="shield">Shield</SelectItem>
                <SelectItem key="truck">Truck</SelectItem>
                <SelectItem key="refresh">Refresh</SelectItem>
                <SelectItem key="check">Check</SelectItem>
                <SelectItem key="clock">Clock</SelectItem>
                <SelectItem key="star">Star</SelectItem>
                <SelectItem key="headset">Headset</SelectItem>
                <SelectItem key="chat">Chat</SelectItem>
              </Select>
              <Input labelPlacement="outside" label="Title" placeholder="শিরোনাম" value={t.title ?? ""} onValueChange={(v) => { setTrust((prev) => prev.map((b, bi) => (bi === i ? { ...b, title: v } : b))); setTrustDirty(true); }} />
              <Input labelPlacement="outside" label="Subtitle" placeholder="ছোট বিবরণ" value={t.subtitle ?? ""} onValueChange={(v) => { setTrust((prev) => prev.map((b, bi) => (bi === i ? { ...b, subtitle: v } : b))); setTrustDirty(true); }} />
            </div>
          </div>
        ))}
        {trust.length < 4 && (
          <button
            type="button"
            onClick={() => { setTrust((prev) => [...prev, { enabled: true, icon: "shield", title: "", subtitle: "" }]); setTrustDirty(true); }}
            className="inline-flex items-center gap-2 px-4 h-9 text-sm font-semibold text-primary border border-primary/30 rounded-xl hover:bg-primary/5 transition"
          >
            <FiPlus /> Add Badge
          </button>
        )}
      </div>

      {/* TESTIMONIALS */}
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-gray-900 dark:text-white">Customer Testimonials</h3>
            <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">
              The &quot;Customer Chronicles&quot; reviews section. Turn it off, edit copy, or add your own reviews.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-slate-300">
              <Switch isSelected={testimonials.enabled !== false} onValueChange={(v) => { setTestimonials((t) => ({ ...t, enabled: v })); setTestimonialsDirty(true); }} color="primary" />
              Show section
            </label>
            {testimonialsDirty && (
              <button
                type="button"
                onClick={saveTestimonials}
                disabled={saving}
                className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all disabled:opacity-60"
              >
                {saving ? <FiUpload className="animate-pulse" /> : <FiCheck />} Save Testimonials
              </button>
            )}
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input labelPlacement="outside" label="Eyebrow" placeholder="CUSTOMER CHRONICLES" value={testimonials.eyebrow ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, eyebrow: v })); setTestimonialsDirty(true); }} />
          <Input labelPlacement="outside" label="Subtitle" placeholder="Real stories from customers..." value={testimonials.subtitle ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, subtitle: v })); setTestimonialsDirty(true); }} />
          <Input labelPlacement="outside" label="Title" placeholder="Loved by" value={testimonials.title ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, title: v })); setTestimonialsDirty(true); }} />
          <Input labelPlacement="outside" label="Accent (highlighted)" placeholder="thousands." value={testimonials.accent ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, accent: v })); setTestimonialsDirty(true); }} />
        </div>
        {(testimonials.items ?? []).map((item, i) => (
          <div key={i} className="rounded-xl border border-gray-100 dark:border-white/6 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-bold uppercase tracking-wide text-gray-400">Review {i + 1}</span>
              <button
                type="button"
                onClick={() => { setTestimonials((t) => ({ ...t, items: (t.items ?? []).filter((_, bi) => bi !== i) })); setTestimonialsDirty(true); }}
                className="text-xs text-red-500 font-semibold hover:underline"
              >
                Remove
              </button>
            </div>
            <div className="flex items-center gap-3">
              <div className="relative shrink-0">
                {item.image ? (
                  <>
                    <img src={item.image} alt="" className="h-14 w-14 rounded-full object-cover border border-gray-200 dark:border-white/10" />
                    <button
                      type="button"
                      onClick={() => { setTestimonials((t) => ({ ...t, items: (t.items ?? []).map((x, xi) => (xi === i ? { ...x, image: undefined } : x)) })); setTestimonialsDirty(true); }}
                      className="absolute -top-1.5 -right-1.5 grid h-5 w-5 place-items-center rounded-full bg-red-500 text-white text-[10px] shadow-md"
                      aria-label="Remove photo"
                    >
                      <FiX size={11} />
                    </button>
                  </>
                ) : (
                  <div className="grid h-14 w-14 place-items-center rounded-full bg-gradient-to-br from-primary to-cyan font-mono text-sm font-bold text-white">
                    {item.init || item.name?.slice(0, 2).toUpperCase() || "?"}
                  </div>
                )}
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-xs font-semibold text-gray-500 dark:text-slate-400 mb-1.5">Profile photo (optional)</p>
                <label
                  htmlFor={`testimonial-pic-${i}`}
                  className="inline-flex cursor-pointer items-center gap-2 px-3 h-9 text-xs font-semibold text-primary border border-primary/30 rounded-xl hover:bg-primary/5 transition"
                >
                  <FiUpload size={13} /> {item.image ? "Change photo" : "Upload photo"}
                </label>
                <input
                  id={`testimonial-pic-${i}`}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) uploadTestimonialImage(i, f); }}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <Input labelPlacement="outside" label="Name" placeholder="Tasnim Mahbub" value={item.name ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, items: (t.items ?? []).map((x, xi) => (xi === i ? { ...x, name: v } : x)) })); setTestimonialsDirty(true); }} />
              <Input labelPlacement="outside" label="Initials" placeholder="TM" value={item.init ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, items: (t.items ?? []).map((x, xi) => (xi === i ? { ...x, init: v } : x)) })); setTestimonialsDirty(true); }} />
              <Input labelPlacement="outside" label="Role" placeholder="Verified Buyer • Dhaka" value={item.role ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, items: (t.items ?? []).map((x, xi) => (xi === i ? { ...x, role: v } : x)) })); setTestimonialsDirty(true); }} />
              <div className="min-w-0">
                <label className="text-xs font-semibold text-gray-500 dark:text-slate-400 block mb-1.5">Rating (1–5)</label>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={String(item.rating ?? 5)}
                  onChange={(e) => { setTestimonials((t) => ({ ...t, items: (t.items ?? []).map((x, xi) => (xi === i ? { ...x, rating: Number(e.target.value) } : x)) })); setTestimonialsDirty(true); }}
                  className="h-10 w-full rounded-lg border border-gray-200 dark:border-white/10 bg-white dark:bg-white/5 px-3 text-sm outline-none focus:border-primary/50"
                />
              </div>
              <Textarea label="Quote" placeholder="The product felt premium..." value={item.quote ?? ""} onValueChange={(v) => { setTestimonials((t) => ({ ...t, items: (t.items ?? []).map((x, xi) => (xi === i ? { ...x, quote: v } : x)) })); setTestimonialsDirty(true); }} className="sm:col-span-4" />
            </div>
          </div>
        ))}
        {(testimonials.items ?? []).length < 12 && (
          <button
            type="button"
            onClick={() => { setTestimonials((t) => ({ ...t, items: [...(t.items ?? []), { name: "", init: "", role: "", quote: "", rating: 5 }] })); setTestimonialsDirty(true); }}
            className="inline-flex items-center gap-2 px-4 h-9 text-sm font-semibold text-primary border border-primary/30 rounded-xl hover:bg-primary/5 transition"
          >
            <FiPlus /> Add Review
          </button>
        )}
      </div>

      {/* FOOTER */}
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display font-bold text-gray-900 dark:text-white">Footer</h3>
            <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">
              Brand, slogan, social links, categories, contact details, copyright and footer links. Turn it off to hide the footer entirely.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-slate-300">
              <Switch isSelected={footer.enabled !== false} onValueChange={(v) => { setFooter((f) => ({ ...f, enabled: v })); setFooterDirty(true); }} color="primary" />
              Show footer
            </label>
            {footerDirty && (
              <button
                type="button"
                onClick={saveFooter}
                disabled={saving}
                className="flex items-center gap-2 px-4 h-9 bg-gradient-to-r from-primary to-indigo-500 text-white text-sm font-bold rounded-xl hover:shadow-lg hover:shadow-primary/30 transition-all disabled:opacity-60"
              >
                {saving ? <FiUpload className="animate-pulse" /> : <FiCheck />} Save Footer
              </button>
            )}
          </div>
        </div>

        {/* Brand */}
        <p className="text-xs font-bold uppercase tracking-wide text-gray-400 pt-1">Brand</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input labelPlacement="outside" label="Brand name" placeholder={config.storeName} value={footer.brand ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, brand: v })); setFooterDirty(true); }} description="Leave empty to use the store name." />
          <Input labelPlacement="outside" label="Logo image URL" placeholder="https://.../logo.png" value={footer.logo ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, logo: v })); setFooterDirty(true); }} description="Leave empty to use the store logo." />
        </div>
        <Input labelPlacement="outside" label="Slogan" placeholder="আপনার স্টোরের স্লোগান লিখুন" value={footer.slogan ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, slogan: v })); setFooterDirty(true); }} />

        {/* Social */}
        <p className="text-xs font-bold uppercase tracking-wide text-gray-400 pt-1">Social links</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input labelPlacement="outside" label="Facebook URL" placeholder="https://facebook.com/yourpage" value={footer.social?.facebook ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, social: { ...(f.social ?? {}), facebook: v } })); setFooterDirty(true); }} />
          <Input labelPlacement="outside" label="YouTube URL" placeholder="https://youtube.com/@yourchannel" value={footer.social?.youtube ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, social: { ...(f.social ?? {}), youtube: v } })); setFooterDirty(true); }} />
          <Input labelPlacement="outside" label="Instagram URL" placeholder="https://instagram.com/yourpage" value={footer.social?.instagram ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, social: { ...(f.social ?? {}), instagram: v } })); setFooterDirty(true); }} />
          <Input labelPlacement="outside" label="WhatsApp link/number" placeholder="https://wa.me/8801XXXXXXXXX or 8801..." value={footer.social?.whatsapp ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, social: { ...(f.social ?? {}), whatsapp: v } })); setFooterDirty(true); }} />
          <Input labelPlacement="outside" label="Phone (call button)" placeholder="+880 1XXX-XXXXXX" value={footer.social?.phone ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, social: { ...(f.social ?? {}), phone: v } })); setFooterDirty(true); }} />
        </div>

        {/* Categories */}
        <div className="flex items-center gap-3 pt-1">
          <label className="flex items-center gap-2 text-sm font-medium text-gray-700 dark:text-slate-300">
            <Switch isSelected={footer.showCategories !== false} onValueChange={(v) => { setFooter((f) => ({ ...f, showCategories: v })); setFooterDirty(true); }} color="primary" />
            Show categories column
          </label>
        </div>
        {footer.showCategories !== false && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input labelPlacement="outside" label="Category heading" placeholder="ক্যাটাগরি" value={footer.categoryTitle ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, categoryTitle: v })); setFooterDirty(true); }} />
              <Input labelPlacement="outside" type="number" label="Max categories" min={1} max={20} value={String(footer.categoryLimit ?? 6)} onValueChange={(v) => { setFooter((f) => ({ ...f, categoryLimit: Number(v) || 6 })); setFooterDirty(true); }} description="Used when no manual categories are set below (auto from store)." />
            </div>
            {(footer.categories ?? []).map((c, i) => (
              <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-3">
                <Input labelPlacement="outside" label="Category label" placeholder="ক্যাটাগরি নাম" value={c.label ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, categories: (f.categories ?? []).map((x, xi) => (xi === i ? { ...x, label: v } : x)) })); setFooterDirty(true); }} />
                <Input labelPlacement="outside" label="URL" placeholder="/categories/slug" value={c.url ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, categories: (f.categories ?? []).map((x, xi) => (xi === i ? { ...x, url: v } : x)) })); setFooterDirty(true); }} />
                <div className="flex items-end pb-1">
                  <button type="button" onClick={() => { setFooter((f) => ({ ...f, categories: (f.categories ?? []).filter((_, bi) => bi !== i) })); setFooterDirty(true); }} className="text-xs text-red-500 font-semibold hover:underline">
                    Remove
                  </button>
                </div>
              </div>
            ))}
            <button
              type="button"
              onClick={() => { setFooter((f) => ({ ...f, categories: [...(f.categories ?? []), { label: "", url: "" }] })); setFooterDirty(true); }}
              className="inline-flex items-center gap-2 px-4 h-9 text-sm font-semibold text-primary border border-primary/30 rounded-xl hover:bg-primary/5 transition"
            >
              <FiPlus /> Add Category (optional — auto-detected when empty)
            </button>
          </>
        )}

        {/* Contact */}
        <p className="text-xs font-bold uppercase tracking-wide text-gray-400 pt-1">Contact</p>
        <Input labelPlacement="outside" label="Contact heading" placeholder="যোগাযোগ" value={footer.contactTitle ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, contactTitle: v })); setFooterDirty(true); }} />
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <Input labelPlacement="outside" label="Address" placeholder="ঠিকানা লিখুন" value={footer.contact?.address ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, contact: { ...(f.contact ?? {}), address: v } })); setFooterDirty(true); }} />
          <Input labelPlacement="outside" label="Phone" placeholder="+880 1XXX-XXXXXX" value={footer.contact?.phone ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, contact: { ...(f.contact ?? {}), phone: v } })); setFooterDirty(true); }} />
          <Input labelPlacement="outside" label="Email" placeholder="info@example.com" value={footer.contact?.email ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, contact: { ...(f.contact ?? {}), email: v } })); setFooterDirty(true); }} />
        </div>

        {/* Bottom */}
        <p className="text-xs font-bold uppercase tracking-wide text-gray-400 pt-1">Bottom bar</p>
        <Input labelPlacement="outside" label="Copyright text" placeholder="© 2026 EPIC Store. All rights reserved." value={footer.copyright ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, copyright: v })); setFooterDirty(true); }} />
        <Input labelPlacement="outside" label="Design credit" placeholder="Designed by Epic Optimize" value={footer.credit ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, credit: v })); setFooterDirty(true); }} />
        {(footer.links ?? []).map((l, i) => (
          <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-3">
            <Input labelPlacement="outside" label="Label" placeholder="Privacy Notice" value={l.label ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, links: (f.links ?? []).map((x, xi) => (xi === i ? { ...x, label: v } : x)) })); setFooterDirty(true); }} />
            <Input labelPlacement="outside" label="URL" placeholder="/ or #shop or https://..." value={l.url ?? ""} onValueChange={(v) => { setFooter((f) => ({ ...f, links: (f.links ?? []).map((x, xi) => (xi === i ? { ...x, url: v } : x)) })); setFooterDirty(true); }} />
            <div className="flex items-end pb-1">
              <button
                type="button"
                onClick={() => { setFooter((f) => ({ ...f, links: (f.links ?? []).filter((_, bi) => bi !== i) })); setFooterDirty(true); }}
                className="text-xs text-red-500 font-semibold hover:underline"
              >
                Remove
              </button>
            </div>
          </div>
        ))}
        <button
          type="button"
          onClick={() => { setFooter((f) => ({ ...f, links: [...(f.links ?? []), { label: "", url: "" }] })); setFooterDirty(true); }}
          className="inline-flex items-center gap-2 px-4 h-9 text-sm font-semibold text-primary border border-primary/30 rounded-xl hover:bg-primary/5 transition"
        >
          <FiPlus /> Add Footer Link
        </button>
      </div>

      <div hidden>
        <button
          type="button"
          onClick={add}
          className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 h-10 text-sm font-bold text-white font-display hover:bg-primary-dark transition-colors"
        >
          <FiPlus /> Add Section
        </button>
        <p className="mt-2 text-xs text-gray-400">Each section shows products from the categories you choose below.</p>
      </div>

      <div hidden>
      {sections.length === 0 && (
        <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-8 text-center text-sm text-gray-400">
          No custom sections yet. Click &quot;Add Section&quot; — otherwise the storefront shows one carousel per category.
        </div>
      )}

      {sections.map((s, idx) => (
        <div key={s.id} className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-5 sm:p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-display font-bold text-gray-900 dark:text-white">Section {idx + 1}</h3>
            <button
              type="button"
              onClick={() => remove(s.id)}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 h-8 text-xs font-semibold text-red-500 hover:bg-red-50 transition-colors"
            >
              <FiTrash2 /> Remove
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input labelPlacement="outside" label="Section Title (optional)" placeholder="e.g. Summer Essentials" value={s.title ?? ""} onValueChange={(v) => update(s.id, { title: v })} />
            <Select
              label="Display Mode"
              selectedKeys={[s.mode]}
              onSelectionChange={(k) => update(s.id, { mode: (Array.from(k as Set<string>)[0] ?? "carousel") as HomeSectionDef["mode"] })}
            >
              <SelectItem key="carousel">Carousel</SelectItem>
              <SelectItem key="grid">Grid</SelectItem>
              <SelectItem key="responsive">Responsive (mobile grid, PC carousel)</SelectItem>
              <SelectItem key="infinite">Infinite carousel (auto-loop)</SelectItem>
            </Select>
            <Input labelPlacement="outside" type="number" min={1} max={50} label="Products in this section" value={String(s.productLimit ?? 8)} onValueChange={(v) => update(s.id, { productLimit: Math.max(1, Math.min(50, Math.floor(Number(v) || 8))) })} />
          </div>

          <div>
            <Select
              label="Categories (one or more)"
              placeholder="Search and select categories..."
              description="Pick one category to show only those products — or pick several to combine them in this section."
              selectionMode="multiple"
              selectedKeys={s.categoryIds}
              onSelectionChange={(keys) => update(s.id, { categoryIds: Array.from(keys as Set<string>) })}
              items={cats}
              isInvalid={!s.categoryIds.length}
              errorMessage="Select at least one category"
              className="w-full"
            >
              {(c) => (
                <SelectItem key={c.id} textValue={c.name}>
                  <div className="flex w-full items-center justify-between gap-3">
                    <span>{c.name}</span>
                    {typeof c._count?.products === "number" && (
                      <span className="font-mono text-xs opacity-70">({c._count.products})</span>
                    )}
                  </div>
                </SelectItem>
              )}
            </Select>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-5 gap-y-4">
            <Switch isSelected={s.auto} onValueChange={(v) => update(s.id, { auto: v })} color="primary" className="gap-2 min-w-0">
              Auto-slide
            </Switch>
            <div className="min-w-0">
              <Input labelPlacement="outside" type="number" min={1} max={60} label="Seconds" value={String(s.seconds)} onValueChange={(v) => update(s.id, { seconds: Math.max(1, Math.min(60, Number(v) || 1)) })} />
            </div>
            <Switch isSelected={s.pagination} onValueChange={(v) => update(s.id, { pagination: v })} color="primary" className="gap-2 min-w-0">
              Pagination dots
            </Switch>
            <Switch isSelected={s.loop} onValueChange={(v) => update(s.id, { loop: v })} color="primary" className="gap-2 min-w-0">
              Loop
            </Switch>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-x-5 gap-y-4">
            <Input labelPlacement="outside" type="number" step="0.5" min="0.5" label="Per view (Mobile)" value={String(s.perView.mobile)} onValueChange={(v) => update(s.id, { perView: { ...s.perView, mobile: Math.max(0.5, Number(v) || 1) } })} />
            <Input labelPlacement="outside" type="number" step="0.5" min="0.5" label="Per view (Tablet)" value={String(s.perView.tablet)} onValueChange={(v) => update(s.id, { perView: { ...s.perView, tablet: Math.max(0.5, Number(v) || 1) } })} />
            <Input labelPlacement="outside" type="number" step="0.5" min="0.5" label="Per view (Desktop)" value={String(s.perView.desktop)} onValueChange={(v) => update(s.id, { perView: { ...s.perView, desktop: Math.max(0.5, Number(v) || 1) } })} />
          </div>

          <Switch isSelected={s.showViewAll} onValueChange={(v) => update(s.id, { showViewAll: v })} color="primary">
            Show &quot;View All&quot; link
          </Switch>
        </div>
      ))}

      <button
        type="button"
        onClick={submit}
        className="px-5 h-10 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors"
      >
        {saving ? "Saving..." : "Save Home Layout"}
      </button>
      </div>
    </div>
  );
}

/* ==================== PAYMENTS ==================== */
function PaymentSettings({ save, saving, config }: { save: (payload: object) => Promise<void>; saving: boolean; config: Config }) {
  const [bkash, setBkash] = useState(Boolean(config.paymentConfig?.bkash?.enabled));
  const [nagad, setNagad] = useState(Boolean(config.paymentConfig?.nagad?.enabled));
  const [ssl, setSsl] = useState(Boolean(config.paymentConfig?.sslcommerz?.enabled));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    save({
      paymentConfig: {
        bkash: { enabled: bkash, mode: f.get("bkashMode") || "sandbox", callbackUrl: f.get("bkashCallback") || undefined, appKey: f.get("bkashKey") || undefined, appSecret: f.get("bkashSecret") || undefined, username: f.get("bkashUser") || undefined, password: f.get("bkashPassword") || undefined },
        nagad: { enabled: nagad, mode: f.get("nagadMode") || "sandbox", callbackUrl: f.get("nagadCallback") || undefined, merchantId: f.get("nagadMerchant") || undefined, merchantNumber: f.get("nagadNumber") || undefined, privateKey: f.get("nagadKey") || undefined },
        sslcommerz: { enabled: ssl, mode: f.get("sslMode") || "sandbox", callbackUrl: f.get("sslCallback") || undefined, sandbox: (f.get("sslMode") || "sandbox") === "sandbox", storeId: f.get("sslStore") || undefined, storePassword: f.get("sslPassword") || undefined },
      },
    });
  }

  function GatewayCard({ title, desc, enabled, setEnabled, children }: { title: string; desc: string; enabled: boolean; setEnabled: (v: boolean) => void; children?: React.ReactNode }) {
    return (
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-slate-200">{title}</p>
            <p className="text-xs text-gray-400 dark:text-slate-500">{desc}</p>
          </div>
          <Switch isSelected={enabled} onValueChange={setEnabled} color="primary" />
        </div>
        {enabled && children}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-6 max-w-3xl">
      <GatewayCard title="bKash Merchant Payment" desc="Accept direct bKash digital payment." enabled={bkash} setEnabled={setBkash}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Select label="Mode" name="bkashMode" defaultSelectedKeys={[config.paymentConfig?.bkash?.mode === "live" ? "live" : "sandbox"]}>
            <SelectItem key="sandbox">Sandbox (Test)</SelectItem>
            <SelectItem key="live">Live (Production)</SelectItem>
          </Select>
          <Input labelPlacement="outside" className="sm:col-span-2" type="url" name="bkashCallback" label="Callback URL" placeholder="https://store.com/api/payment/bkash/callback" defaultValue={config.paymentConfig?.bkash?.callbackUrl ?? ""} description="Use the callback endpoint shown for this store in your bKash merchant dashboard." />
          <SecretRevealInput name="bkashKey" label="App Key" scope="payments" field="bkash.appKey" saved={config.paymentConfig?.bkash?.appKey} />
          <SecretRevealInput name="bkashSecret" label="App Secret" scope="payments" field="bkash.appSecret" saved={config.paymentConfig?.bkash?.appSecret} />
        </div>
      </GatewayCard>

      <GatewayCard title="Nagad Merchant Payment" desc="Accept Nagad mobile banking payments." enabled={nagad} setEnabled={setNagad}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Select label="Mode" name="nagadMode" defaultSelectedKeys={[config.paymentConfig?.nagad?.mode === "live" ? "live" : "sandbox"]}>
            <SelectItem key="sandbox">Sandbox (Test)</SelectItem>
            <SelectItem key="live">Live (Production)</SelectItem>
          </Select>
          <Input labelPlacement="outside" className="sm:col-span-2" type="url" name="nagadCallback" label="Callback URL" defaultValue={config.paymentConfig?.nagad?.callbackUrl ?? ""} description="Use the callback endpoint registered in your Nagad merchant account." />
          <Input labelPlacement="outside" name="nagadMerchant" label="Merchant ID" defaultValue={config.paymentConfig?.nagad?.merchantId ?? ""} description="Find in your Nagad merchant portal." />
          <Input labelPlacement="outside" name="nagadNumber" label="Merchant Number" defaultValue={config.paymentConfig?.nagad?.merchantNumber ?? ""} description="Your Nagad merchant payment number." />
        </div>
      </GatewayCard>

      <GatewayCard title="SSLCommerz Gateway" desc="Accept Visa/Mastercard, Amex, and internet banking." enabled={ssl} setEnabled={setSsl}>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Select label="Mode" name="sslMode" defaultSelectedKeys={[config.paymentConfig?.sslcommerz?.mode === "live" ? "live" : "sandbox"]}>
            <SelectItem key="sandbox">Sandbox (Test)</SelectItem>
            <SelectItem key="live">Live (Production)</SelectItem>
          </Select>
          <Input labelPlacement="outside" name="sslStore" label="Store ID" defaultValue={config.paymentConfig?.sslcommerz?.storeId ?? ""} description="Copy the Store ID from the SSLCommerz dashboard." />
          <SecretRevealInput name="sslPassword" label="Store Password" scope="payments" field="sslcommerz.storePassword" saved={config.paymentConfig?.sslcommerz?.storePassword} />
        </div>
      </GatewayCard>

      <button type="submit" className="px-5 h-10 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors">
        {saving ? "Saving..." : "Save Payment Settings"}
      </button>
    </form>
  );
}

/* ==================== HERO BANNER ==================== */
function BannerSettings({ save, saving, config, token }: { save: (payload: object) => Promise<void>; saving: boolean; config: Config; token: string }) {
  const current = config.heroBannerConfig ?? {};
  const [enabled, setEnabled] = useState(current.enabled !== false);
  const [announceText, setAnnounceText] = useState(current.announceText ?? "");
  const [pillEnabled, setPillEnabled] = useState(current.trendingPill?.enabled !== false);
  const [pillTop, setPillTop] = useState(current.trendingPill?.topText ?? "Trending Item");
  const [pillBottom, setPillBottom] = useState(current.trendingPill?.bottomText ?? "Rated 4.9 ★ by customers");
  const [announceBadge, setAnnounceBadge] = useState(current.announceBadge ?? "Festive Drop 2026");
  const [announceLinkLabel, setAnnounceLinkLabel] = useState(current.announceLinkLabel ?? "Explore Drops");
  const [announceLink, setAnnounceLink] = useState(current.announceLink ?? "#categories");
  const [heroSeconds, setHeroSeconds] = useState(String(current.seconds ?? 6));
  const [mediaItems, setMediaItems] = useState<{ url: string; filename: string; altText?: string | null }[]>([]);
  const [mediaPickerSlide, setMediaPickerSlide] = useState<string | null>(null);
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState("");

  type SlideData = {
    id: string;
    image: string;
    badge: string;
    title: string;
    accent: string;
    subtitle: string;
    buttonLabel: string;
    buttonLink: string;
    secondaryLabel: string;
    secondaryLink: string;
    uploading: boolean;
  };

  const makeEmptySlide = (): SlideData => ({
    id: crypto.randomUUID(),
    image: "", badge: "", title: "", accent: "", subtitle: "",
    buttonLabel: "", buttonLink: "", secondaryLabel: "", secondaryLink: "",
    uploading: false,
  });

  const [slides, setSlides] = useState<SlideData[]>(() => {
    const raw = current.slides as SlideData[] | undefined;
    if (raw && raw.length > 0) {
      return raw.map((s) => ({
        id: s.id || crypto.randomUUID(),
        image: s.image ?? "",
        badge: s.badge ?? "",
        title: s.title ?? "",
        accent: s.accent ?? "",
        subtitle: s.subtitle ?? "",
        buttonLabel: s.buttonLabel ?? "",
        buttonLink: s.buttonLink ?? "",
        secondaryLabel: s.secondaryLabel ?? "",
        secondaryLink: s.secondaryLink ?? "",
        uploading: false,
      }));
    }
    if (current.image || current.title) {
      return [{
        id: crypto.randomUUID(),
        image: current.image ?? "",
        badge: current.badge ?? "",
        title: current.title ?? "",
        accent: current.accent ?? "",
        subtitle: current.subtitle ?? "",
        buttonLabel: current.buttonLabel ?? "",
        buttonLink: current.buttonLink ?? "",
        secondaryLabel: current.secondaryLabel ?? "",
        secondaryLink: current.secondaryLink ?? "",
        uploading: false,
      }];
    }
    return [makeEmptySlide()];
  });

  const latestConfigRef = useRef(config);
  latestConfigRef.current = config;
  useEffect(() => {
    const raw = latestConfigRef.current.heroBannerConfig?.slides as SlideData[] | undefined;
    if (raw && raw.length > 0) {
      setSlides(raw.map((s) => ({
        id: s.id || crypto.randomUUID(),
        image: s.image ?? "",
        badge: s.badge ?? "",
        title: s.title ?? "",
        accent: s.accent ?? "",
        subtitle: s.subtitle ?? "",
        buttonLabel: s.buttonLabel ?? "",
        buttonLink: s.buttonLink ?? "",
        secondaryLabel: s.secondaryLabel ?? "",
        secondaryLink: s.secondaryLink ?? "",
        uploading: false,
      })));
    }
  }, [config.heroBannerConfig]);

  function updateSlide(id: string, patch: Partial<SlideData>) {
    setSlides((old) => old.map((s) => (s.id === id ? { ...s, ...patch } : s)));
  }

  async function toggleMediaPicker(id: string) {
    if (mediaPickerSlide === id) { setMediaPickerSlide(null); return; }
    setMediaPickerSlide(id);
    setMediaError("");
    if (mediaItems.length) return;
    setMediaLoading(true);
    try {
      const response = await api("/api/admin/media", token);
      const result = await response.json();
      const data = Array.isArray(result) ? result : result?.items;
      if (!response.ok || !Array.isArray(data)) throw new Error(result?.error ?? "Could not load image library");
      setMediaItems(data);
    } catch (error) {
      setMediaError(error instanceof Error ? error.message : "Could not load image library");
    } finally { setMediaLoading(false); }
  }

  async function handleUpload(id: string, event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    updateSlide(id, { uploading: true });
    try {
      const form = new FormData();
      form.append("image", file);
      form.append("kind", "hero");
      const response = await fetch(apiUrl + "/api/admin/upload", { method: "POST", body: form });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      updateSlide(id, { image: data.url, uploading: false });
      toast.success("Image uploaded");
    } catch (error) {
      updateSlide(id, { uploading: false });
      toast.error(error instanceof Error ? error.message : "Upload failed");
    } finally {
      event.target.value = "";
    }
  }

  function submit() {
    const cleaned = slides
      .filter((s) => s.image || s.title)
      .map((s) => ({
        id: s.id,
        image: s.image || null,
        badge: s.badge || null,
        title: s.title || null,
        accent: s.accent || null,
        subtitle: s.subtitle || null,
        buttonLabel: s.buttonLabel || null,
        buttonLink: s.buttonLink || null,
        secondaryLabel: s.secondaryLabel || null,
        secondaryLink: s.secondaryLink || null,
      }));
    save({
      heroBannerConfig: {
        enabled,
        announceText: announceText || null,
        announceBadge: announceBadge || null,
        announceLinkLabel: announceLinkLabel || null,
        announceLink: announceLink || null,
        seconds: Math.max(2, Math.min(30, Number(heroSeconds) || 6)),
        trendingPill: {
          enabled: pillEnabled,
          topText: pillTop || null,
          bottomText: pillBottom || null,
        },
        image: cleaned[0]?.image ?? null,
        badge: cleaned[0]?.badge ?? null,
        title: cleaned[0]?.title ?? null,
        accent: cleaned[0]?.accent ?? null,
        subtitle: cleaned[0]?.subtitle ?? null,
        buttonLabel: cleaned[0]?.buttonLabel ?? null,
        buttonLink: cleaned[0]?.buttonLink ?? null,
        secondaryLabel: cleaned[0]?.secondaryLabel ?? null,
        secondaryLink: cleaned[0]?.secondaryLink ?? null,
        slides: cleaned,
      },
    });
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <div className="flex items-center justify-between mb-4">
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-slate-200">Hero banner slider</p>
            <p className="text-xs text-gray-400 dark:text-slate-500">Add one or more banners. With multiple banners they will auto-slide in a carousel.</p>
          </div>
          <Switch isSelected={enabled} onValueChange={setEnabled} color="primary" />
        </div>
        <Input labelPlacement="outside" label="Top announcement text" placeholder="e.g. নতুন কালেকশন লাইভ" value={announceText} onValueChange={setAnnounceText} description="The message shown above the header." />
        {announceText && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-2">
            <Input labelPlacement="outside" label="Badge pill text" placeholder="Festive Drop 2026" value={announceBadge} onValueChange={setAnnounceBadge} />
            <Input labelPlacement="outside" label="Link text" placeholder="Explore Drops" value={announceLinkLabel} onValueChange={setAnnounceLinkLabel} />
            <Input labelPlacement="outside" label="Link URL" placeholder="#categories" value={announceLink} onValueChange={setAnnounceLink} />
          </div>
        )}
        <Input
          type="number"
          labelPlacement="outside"
          label="Hero carousel seconds (auto-slide interval)"
          min={2}
          max={30}
          value={heroSeconds}
          onValueChange={setHeroSeconds}
          description="Seconds each banner shows before auto-sliding."
        />

        <div className="rounded-xl border border-gray-100 dark:border-white/6 bg-gray-50/60 dark:bg-white/3 p-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium text-gray-800 dark:text-slate-200">Floating trending badge</p>
              <p className="text-xs text-gray-400 dark:text-slate-500">Small &quot;Trending Item&quot; card floating on the banner. Turn off to hide on your store.</p>
            </div>
            <Switch isSelected={pillEnabled} onValueChange={setPillEnabled} color="primary" />
          </div>
          {pillEnabled && (
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Input labelPlacement="outside" label="Top line" placeholder="e.g. Trending Item" value={pillTop} onValueChange={setPillTop} />
              <Input labelPlacement="outside" label="Bottom line" placeholder="e.g. Rated 4.9 ★ by customers" value={pillBottom} onValueChange={setPillBottom} />
            </div>
          )}
        </div>
      </div>

      {slides.map((slide, idx) => (
        <div key={slide.id} className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6 space-y-5">
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold text-gray-800 dark:text-slate-200">Banner {idx + 1}</p>
            {slides.length > 1 && (
              <button
                type="button"
                onClick={() => setSlides((old) => old.filter((s) => s.id !== slide.id))}
                className="icon-square-btn text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10"
              >
                <FiTrash2 size={14} />
              </button>
            )}
          </div>

          <div className="flex items-start gap-4">
            {slide.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={slide.image} alt={`Banner ${idx + 1}`} className="h-32 w-56 object-cover rounded-xl border border-gray-100 dark:border-white/6" />
            ) : (
              <div className="grid h-32 w-56 place-items-center rounded-xl border border-dashed border-gray-200 dark:border-white/10 text-xs text-gray-400">No image yet</div>
            )}
            <div className="space-y-2">
              <label className="flex items-center gap-2 px-4 h-10 bg-gray-900 dark:bg-white/10 text-white text-xs font-bold rounded-xl cursor-pointer hover:bg-gray-700 transition-colors">
                <FiBox size={14} />
                {slide.uploading ? "Uploading..." : "Upload Image"}
                <input type="file" accept="image/*" className="hidden" onChange={(e) => handleUpload(slide.id, e)} disabled={slide.uploading} />
              </label>
              <button type="button" onClick={() => toggleMediaPicker(slide.id)} className="flex items-center gap-2 px-3 h-9 rounded-lg border border-primary/20 text-xs font-semibold text-primary hover:bg-primary/5">
                <FiImage size={14} /> {mediaPickerSlide === slide.id ? "Hide existing images" : "Use an existing image"}
              </button>
              {slide.image && (
                <button type="button" onClick={() => updateSlide(slide.id, { image: "" })} className="px-3 h-8 rounded-lg text-xs font-semibold text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/10 transition-colors">
                  Remove
                </button>
              )}
            </div>
          </div>
          {mediaPickerSlide === slide.id && (
            <div className="rounded-xl border border-gray-100 p-3 dark:border-white/10">
              {mediaLoading ? <p className="py-5 text-center text-sm text-gray-500">Loading images...</p> : mediaError ? <p role="alert" className="py-5 text-center text-sm text-rose-600">{mediaError}</p> : mediaItems.length ? (
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                  {mediaItems.map((image) => <button type="button" key={image.url} onClick={() => { updateSlide(slide.id, { image: image.url }); setMediaPickerSlide(null); }} className={`overflow-hidden rounded-lg border-2 ${slide.image === image.url ? "border-primary" : "border-transparent"}`} title={image.filename}>
                    <img src={image.url} alt={image.altText ?? image.filename} className="h-20 w-full object-cover" />
                  </button>)}
                </div>
              ) : <p className="py-5 text-center text-sm text-gray-500">No existing images found. Upload one above.</p>}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input labelPlacement="outside" label="Badge" placeholder="e.g. নতুন কালেকশন" value={slide.badge} onValueChange={(v) => updateSlide(slide.id, { badge: v })} />
            <Input labelPlacement="outside" label="Title (first line)" placeholder="Objects for" value={slide.title} onValueChange={(v) => updateSlide(slide.id, { title: v })} />
            <Input labelPlacement="outside" className="sm:col-span-2" label="Title (accent line)" placeholder="a softer daily life." value={slide.accent} onValueChange={(v) => updateSlide(slide.id, { accent: v })} />
            <Textarea className="sm:col-span-2" label="Subtitle" minRows={2} placeholder="Thoughtfully curated premium pieces..." value={slide.subtitle} onValueChange={(v) => updateSlide(slide.id, { subtitle: v })} />
            <Input labelPlacement="outside" label="Primary button text" placeholder="Explore Collection" value={slide.buttonLabel} onValueChange={(v) => updateSlide(slide.id, { buttonLabel: v })} />
            <Input labelPlacement="outside" label="Primary button link" placeholder="#shop or /products/slug or https://..." value={slide.buttonLink} onValueChange={(v) => updateSlide(slide.id, { buttonLink: v })} />
            <Input labelPlacement="outside" label="Secondary button text" placeholder="Shop by Category" value={slide.secondaryLabel} onValueChange={(v) => updateSlide(slide.id, { secondaryLabel: v })} />
            <Input labelPlacement="outside" label="Secondary button link" placeholder="#categories" value={slide.secondaryLink} onValueChange={(v) => updateSlide(slide.id, { secondaryLink: v })} />
          </div>
        </div>
      ))}

      <button
        type="button"
        onClick={() => setSlides((old) => [...old, makeEmptySlide()])}
        className="flex items-center gap-2 px-4 py-2.5 rounded-xl border-2 border-dashed border-gray-200 dark:border-white/10 text-sm font-semibold text-gray-500 hover:border-primary hover:text-primary transition-colors"
      >
        <FiPlus size={16} /> Add Another Banner
      </button>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={submit}
          className="px-5 h-10 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors"
        >
          {saving ? "Saving..." : "Save Hero Banners"}
        </button>
        {!enabled && <span className="text-xs text-gray-400">Hero banner is currently hidden.</span>}
        <span className="text-xs text-gray-400">{slides.length} banner{slides.length !== 1 ? "s" : ""}</span>
      </div>
    </div>
  );
}

/* ==================== DELIVERY ==================== */
function SecretRevealInput({ name, label, scope, field, saved }: { name: string; label: string; scope: string; field: string; saved?: string }) {
  const [value, setValue] = useState("");
  const [revealed, setRevealed] = useState(false);
  const hasSaved = Boolean(saved);
  const hint = scope === "payments" ? "Find this credential in the matching gateway merchant dashboard/API credential page." : scope === "courier" ? "Find this credential in the courier provider's merchant API settings." : scope === "storage" ? "Find this key in your object storage access management page." : "Find this password in your mailbox provider's SMTP setup settings.";
  async function reveal() {
    if (revealed) { setRevealed(false); return; }
    if (!value && hasSaved) {
      try { const response = await fetch(`/api/admin/config/reveal/${scope}/${field.replaceAll(".", "-")}`, { cache: "no-store" }); const data = await response.json(); if (!response.ok) throw new Error(data.error); setValue(data.value); }
      catch (error) { toast.error(error instanceof Error ? error.message : "Could not reveal saved secret"); return; }
    }
    setRevealed(true);
  }
  return <div className="space-y-1"><Input labelPlacement="outside" name={name} label={label} value={value} onValueChange={setValue} type={revealed ? "text" : "password"} placeholder={hasSaved ? "Saved secret (leave blank to keep)" : "Enter secret"} /><Button type="button" size="sm" variant="light" className="min-h-10" onPress={reveal}>{revealed ? "Hide secret" : hasSaved ? "Reveal saved secret" : "Show entry"}</Button><p className="text-xs text-gray-500">{hint} Stored encrypted. Leave blank to keep the saved value.</p></div>;
}

function DeliverySettings({ save, saving, config, token, isAdmin, mode = "delivery" }: { save: (payload: object) => Promise<void>; saving: boolean; config: Config; token: string; isAdmin: boolean; mode?: "delivery" | "courier" | "email" }) {
  const [steadfast, setSteadfast] = useState(Boolean(config.courierConfig?.steadfast?.enabled));
  const [pathao, setPathao] = useState(Boolean(config.courierConfig?.pathao?.enabled));
  const [redx, setRedx] = useState(Boolean(config.courierConfig?.redx?.enabled));
  const [carrybee, setCarrybee] = useState(Boolean(config.courierConfig?.carrybee?.enabled));
  const [testSending, setTestSending] = useState(false);
  const [courierTest, setCourierTest] = useState("");
  const [deliveryError, setDeliveryError] = useState("");
  const [shippingOptions, setShippingOptions] = useState<{ id: string; name: string; charge: string }[]>(
    (config.shippingConfig?.options ?? []).map((option, index) => ({ id: option.id ?? `shipping-${index}`, name: option.name ?? "", charge: option.charge != null ? String(option.charge) : "" })),
  );

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    setDeliveryError("");
    const host = String(f.get("emailHost") ?? "").trim();
    const port = Number(f.get("emailPort"));
    const fromEmail = String(f.get("fromEmail") ?? "").trim();
    if (host && (!Number.isInteger(port) || port < 1 || port > 65535)) { setDeliveryError("SMTP port must be between 1 and 65535."); toast.error("SMTP port must be between 1 and 65535."); return; }
    if (host && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fromEmail)) { setDeliveryError("Enter a valid sender email address."); toast.error("Enter a valid sender email address."); return; }
    if (shippingOptions.some((option) => option.name.trim() && (!Number.isFinite(Number(option.charge)) || Number(option.charge) < 0 || Number(option.charge) > 100000))) { setDeliveryError("Each shipping charge must be between 0 and 100,000 BDT."); return; }
    if (!isAdmin) {
      save({ shippingConfig: { options: shippingOptions.filter((option) => option.name.trim()).map((option) => ({ ...option, name: option.name.trim(), charge: Number(option.charge) || 0 })) } });
      return;
    }
    save({
      emailConfig: host
        ? { host, port, user: f.get("emailUser"), pass: f.get("emailPass"), fromEmail }
        : undefined,
      courierConfig: {
        steadfast: { enabled: steadfast, apiKey: f.get("steadfastKey") || undefined, secretKey: f.get("steadfastSecret") || undefined },
        pathao: { enabled: pathao, mode: f.has("pathaoMode") ? f.get("pathaoMode") : undefined, apiToken: f.get("pathaoApiToken") || undefined, refreshToken: f.get("pathaoRefreshToken") || undefined, storeId: Number(f.get("pathaoStoreId")) || undefined, defaultWeightKg: Number(f.get("pathaoWeight")) || undefined },
        redx: { enabled: redx, mode: f.has("redxMode") ? f.get("redxMode") : undefined, apiKey: f.get("redxKey") || undefined, pickupStoreId: Number(f.get("redxPickupStoreId")) || undefined, defaultWeightGrams: Number(f.get("redxWeight")) || undefined, isClosedBox: f.has("redxWeight") ? f.get("redxClosedBox") === "on" : undefined },
        carrybee: { enabled: carrybee, mode: f.has("carrybeeMode") ? f.get("carrybeeMode") : undefined, clientId: f.get("carrybeeClientId") || undefined, clientSecret: f.get("carrybeeClientSecret") || undefined, clientContext: f.get("carrybeeClientContext") || undefined, storeId: f.get("carrybeeStoreId") || undefined, defaultWeightGrams: Number(f.get("carrybeeWeight")) || undefined, isClosedBox: f.has("carrybeeWeight") ? f.get("carrybeeClosedBox") === "on" : undefined },
      },
      shippingConfig: {
        options: shippingOptions.filter((option) => option.name.trim()).map((option) => ({ ...option, name: option.name.trim(), charge: Number(option.charge) || 0 })),
      },
    });
  }

  async function testCourier(provider: "steadfast" | "pathao" | "redx" | "carrybee") {
    setCourierTest(`${provider}:testing`);
    try {
      const response = await fetch(apiUrl + "/api/admin/test-courier", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Courier connection failed");
      setCourierTest(`${provider}:${data.message}`); toast.success(data.message);
    } catch (error) { const message = error instanceof Error ? error.message : "Courier connection failed"; setCourierTest(`${provider}:${message}`); toast.error(message); }
  }

  function CourierSection({ label, description, selected, onChange, accent, children }: { label: string; description: string; selected: boolean; onChange: (v: boolean) => void; accent: string; children?: React.ReactNode }) {
    const [open, setOpen] = useState(selected);
    return (
      <section className={`overflow-hidden rounded-2xl border bg-white shadow-sm dark:bg-[#151522] ${selected ? "border-gray-200 dark:border-white/10" : "border-gray-100 dark:border-white/6"}`}>
        <div className="flex items-center gap-3 px-4 py-3 sm:px-5" style={{ borderLeft: `4px solid ${accent}` }}>
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-white" style={{ background: accent }}><FiTruck size={18} aria-hidden="true" /></span>
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="min-h-11 min-w-0 flex-1 text-left">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-display text-base font-bold text-gray-900 dark:text-white">{label}</span>
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${selected ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300" : "bg-gray-100 text-gray-500 dark:bg-white/8 dark:text-slate-400"}`}>{selected ? "Enabled" : "Disabled"}</span>
            </span>
            <span className="mt-0.5 block text-xs text-gray-400 dark:text-slate-500">{description}</span>
          </button>
          <Switch isSelected={selected} onValueChange={(v) => { onChange(v); if (v) setOpen(true); }} color="primary" aria-label={`${label} enabled`} />
          <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-label={`${open ? "Collapse" : "Expand"} ${label}`} className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-lg text-slate-400 transition hover:bg-gray-50 dark:hover:bg-white/5">
            <FiChevronDown size={18} className={`transition-transform duration-300 ${open ? "rotate-180" : ""}`} />
          </button>
        </div>
        {open && <div className="border-t border-gray-100 px-4 py-4 dark:border-white/6 sm:px-5">{children}</div>}
      </section>
    );
  }

  return (
    <form onSubmit={submit} className="space-y-6 max-w-3xl">
      {deliveryError && <p role="alert" className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">{deliveryError}</p>}
      {isAdmin && mode === "email" && <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-5">Email SMTP</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <Input labelPlacement="outside" name="emailHost" label="SMTP Host" placeholder="smtp.gmail.com" defaultValue={config.emailConfig?.host ?? ""} description="Find the SMTP hostname in your email provider's mail client settings." />
          <Input labelPlacement="outside" name="emailPort" type="number" min={1} max={65535} label="SMTP Port" defaultValue={config.emailConfig ? String(config.emailConfig.port) : "587"} description="Use the port provided by your email host, commonly 465 or 587." />
          <Input labelPlacement="outside" name="emailUser" label="SMTP User" defaultValue={config.emailConfig?.user ?? ""} description="Usually the full mailbox email address." />
          <SecretRevealInput name="emailPass" label="SMTP Password" scope="email" field="pass" saved={config.emailConfig?.pass} />
          <Input labelPlacement="outside" className="sm:col-span-2" name="fromEmail" type="email" label="Sender Email" defaultValue={config.emailConfig?.fromEmail ?? ""} description="Must be an address permitted by your SMTP account." />
        </div>
        <button
          type="button"
          disabled={testSending || !config.emailConfigured}
          onClick={async () => {
            const to = window.prompt("Send test email to:", config.emailConfig?.fromEmail ?? "");
            if (!to) return;
            setTestSending(true);
            try {
              const response = await fetch(apiUrl + "/api/admin/test-email", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ to }),
              });
              const data = await response.json();
              if (!response.ok) throw new Error(data.error);
              toast.success(`Test email sent to ${to}!`);
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not send test email");
            } finally {
              setTestSending(false);
            }
          }}
          className="mt-4 inline-flex items-center gap-2 px-4 h-9 text-sm font-semibold text-primary border border-primary/30 rounded-xl hover:bg-primary/5 transition disabled:opacity-50"
        >
          {testSending ? <FiLoader className="animate-spin" size={14} /> : <FiSend size={14} />} Send Test Email
        </button>
        {!config.emailConfigured && (
          <p className="mt-2 text-xs text-gray-400">Save the SMTP settings above first, then send a test email.</p>
        )}
      </div>}
      {isAdmin && mode === "courier" && <div>
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-1">Delivery Couriers</h3>
        <p className="text-xs text-gray-400 dark:text-slate-500 mb-4">Each courier has its own section. Open a section to set it up, switch it on, save, then test the connection.</p>
        <div className="space-y-4">
          <CourierSection label="Steadfast" description="Automate order shipments via Steadfast Courier." selected={steadfast} onChange={setSteadfast} accent="#0ea5e9">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <SecretRevealInput name="steadfastKey" label="API Key" scope="courier" field="steadfast.apiKey" saved={config.courierConfig?.steadfast?.apiKey} />
              <SecretRevealInput name="steadfastSecret" label="Secret Key" scope="courier" field="steadfast.secretKey" saved={config.courierConfig?.steadfast?.secretKey} />
              <Button type="button" variant="bordered" className="min-h-11" onPress={() => testCourier("steadfast")}>Test Steadfast connection</Button>
              {courierTest.startsWith("steadfast:") && <p role="status" className="text-xs text-gray-600 sm:col-span-2">{courierTest.slice(10)}</p>}
            </div>
          </CourierSection>
          <CourierSection label="Pathao" description="Automate order shipments via Pathao Logistics (API V2.0)." selected={pathao} onChange={setPathao} accent="#e11d48">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Select name="pathaoMode" label="API mode" defaultSelectedKeys={[config.courierConfig?.pathao?.mode ?? "sandbox"]} description="Sandbox: courier-api-sandbox.pathao.com. Live: courier-api.pathao.com. Use the token from the same environment."><SelectItem key="sandbox">Sandbox (test)</SelectItem><SelectItem key="live">Live</SelectItem></Select>
              <Input labelPlacement="outside" name="pathaoStoreId" type="number" min={1} label="Store ID (optional)" defaultValue={config.courierConfig?.pathao?.storeId ? String(config.courierConfig.pathao.storeId) : ""} description="Leave blank to use your default Pathao store automatically. Test connection shows your store ID." />
              <SecretRevealInput name="pathaoApiToken" label="API Token" scope="courier" field="pathao.apiToken" saved={config.courierConfig?.pathao?.apiToken} />
              <SecretRevealInput name="pathaoRefreshToken" label="Refresh Token (recommended)" scope="courier" field="pathao.refreshToken" saved={config.courierConfig?.pathao?.refreshToken} />
              <Input labelPlacement="outside" name="pathaoWeight" type="number" min={0.5} max={10} step={0.1} label="Default parcel weight (kg)" defaultValue={String(config.courierConfig?.pathao?.defaultWeightKg ?? 0.5)} description="Pathao requires 0.5 to 10 kg per parcel." />
              <p className="text-xs text-gray-500 sm:col-span-2">In the Pathao merchant panel open Developer&apos;s API, select API V2.0, create a key and copy its api_token. The refresh token is shown when the key is created or regenerated; save it here so an expired API token can renew itself. Save these settings first, then test the connection.</p>
              <Button type="button" variant="bordered" className="min-h-11" onPress={() => testCourier("pathao")}>Test Pathao connection</Button>
              {courierTest.startsWith("pathao:") && <p role="status" className="text-xs text-gray-600 sm:col-span-2">{courierTest.slice(7)}</p>}
            </div>
          </CourierSection>
          <CourierSection label="RedX" description="Automate order shipments via RedX OpenAPI." selected={redx} onChange={setRedx} accent="#dc2626">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Select name="redxMode" label="API mode" defaultSelectedKeys={[config.courierConfig?.redx?.mode ?? (config.courierConfig?.redx?.apiKey ? "live" : "sandbox")]} description="Sandbox: sandbox.redx.com.bd. Live: openapi.redx.com.bd. Use the token from the same environment."><SelectItem key="sandbox">Sandbox (test)</SelectItem><SelectItem key="live">Live</SelectItem></Select>
              <Input labelPlacement="outside" name="redxPickupStoreId" type="number" min={1} label="Pickup Store ID (optional)" defaultValue={config.courierConfig?.redx?.pickupStoreId ? String(config.courierConfig.redx.pickupStoreId) : ""} description="Leave blank to use your first RedX pickup store automatically. Test connection shows your pickup store ID." />
              <SecretRevealInput name="redxKey" label="API Access Token" scope="courier" field="redx.apiKey" saved={config.courierConfig?.redx?.apiKey} />
              <Input labelPlacement="outside" name="redxWeight" type="number" min={1} step={50} label="Default parcel weight (grams)" defaultValue={String(config.courierConfig?.redx?.defaultWeightGrams ?? 500)} description="RedX weight is in grams, for example 500 for 0.5 kg." />
              <label className="flex min-h-11 items-center gap-2 text-sm text-gray-700 dark:text-slate-200"><input name="redxClosedBox" type="checkbox" defaultChecked={Boolean(config.courierConfig?.redx?.isClosedBox)} className="h-5 w-5" /> Closed box (customer cannot open before payment)</label>
              <p className="text-xs text-gray-500 sm:col-span-2">In the RedX merchant panel open Developer APIs and copy the token for the environment you selected above. Save these settings first, then test the connection.</p>
              <Button type="button" variant="bordered" className="min-h-11" onPress={() => testCourier("redx")}>Test RedX connection</Button>
              {courierTest.startsWith("redx:") && <p role="status" className="text-xs text-gray-600 sm:col-span-2">{courierTest.slice(5)}</p>}
            </div>
          </CourierSection>
          <CourierSection label="CarryBee" description="Automate order shipments via CarryBee Developers API v2." selected={carrybee} onChange={setCarrybee} accent="#f59e0b">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Select name="carrybeeMode" label="API mode" defaultSelectedKeys={[config.courierConfig?.carrybee?.mode ?? "sandbox"]} description="Sandbox: sandbox.carrybee.com. Live: developers.carrybee.com. Use the credentials from the same environment."><SelectItem key="sandbox">Sandbox (test)</SelectItem><SelectItem key="live">Live</SelectItem></Select>
              <Input labelPlacement="outside" name="carrybeeStoreId" label="Store ID (optional)" defaultValue={config.courierConfig?.carrybee?.storeId ?? ""} description="Leave blank to use your default CarryBee pickup store automatically. Test connection shows your store ID." />
              <Input labelPlacement="outside" name="carrybeeClientId" label="Client ID" defaultValue={config.courierConfig?.carrybee?.clientId ?? ""} placeholder="CarryBee Client ID" />
              <SecretRevealInput name="carrybeeClientSecret" label="Client Secret" scope="courier" field="carrybee.clientSecret" saved={config.courierConfig?.carrybee?.clientSecret} />
              <SecretRevealInput name="carrybeeClientContext" label="Client Context" scope="courier" field="carrybee.clientContext" saved={config.courierConfig?.carrybee?.clientContext} />
              <Input labelPlacement="outside" name="carrybeeWeight" type="number" min={1} max={25000} step={50} label="Default parcel weight (grams)" defaultValue={String(config.courierConfig?.carrybee?.defaultWeightGrams ?? 500)} description="CarryBee weight is in grams, for example 500 for 0.5 kg." />
              <label className="flex min-h-11 items-center gap-2 text-sm text-gray-700 dark:text-slate-200"><input name="carrybeeClosedBox" type="checkbox" defaultChecked={Boolean(config.courierConfig?.carrybee?.isClosedBox)} className="h-5 w-5" /> Closed box (customer cannot open before payment)</label>
              <p className="text-xs text-gray-500 sm:col-span-2">In the CarryBee merchant panel open Developer, then API Credentials, and copy the Client ID, Client Secret and Client Context for the environment you selected above. Save these settings first, then test the connection.</p>
              <Button type="button" variant="bordered" className="min-h-11" onPress={() => testCourier("carrybee")}>Test CarryBee connection</Button>
              {courierTest.startsWith("carrybee:") && <p role="status" className="text-xs text-gray-600 sm:col-span-2">{courierTest.slice(9)}</p>}
            </div>
          </CourierSection>
        </div>
      </div>}
      {mode === "delivery" && <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-1">Shipping Charges</h3>
        <p className="text-xs text-gray-400 dark:text-slate-500 mb-5">Add named delivery choices and charges for customers to select at checkout.</p>
        <div className="space-y-3 mb-5">
          {shippingOptions.map((option, index) => <div key={option.id} className="grid grid-cols-1 sm:grid-cols-[1fr_160px_auto] gap-3 items-end">
            <Input labelPlacement="outside" label="Option name shown at checkout" placeholder="Inside Dhaka" value={option.name} onValueChange={(name) => setShippingOptions((prev) => prev.map((item, i) => i === index ? { ...item, name } : item))} />
            <Input labelPlacement="outside" type="number" min={0} label="Charge (৳)" value={option.charge} onValueChange={(charge) => setShippingOptions((prev) => prev.map((item, i) => i === index ? { ...item, charge } : item))} />
            <button type="button" onClick={() => setShippingOptions((prev) => prev.filter((_, i) => i !== index))} className="h-10 px-3 text-sm font-semibold text-danger hover:bg-danger/5 rounded-xl">Remove</button>
          </div>)}
          <button type="button" onClick={() => setShippingOptions((prev) => [...prev, { id: `shipping-${Date.now()}`, name: "", charge: "" }])} className="inline-flex items-center gap-1.5 px-4 h-9 text-sm font-semibold text-primary border border-primary/30 rounded-xl hover:bg-primary/5 transition">+ Add Shipping Option</button>
        </div>
      </div>}

      {isAdmin && mode === "email" && <FailedEmails token={token} />}

      <button type="submit" className="mt-4 sticky bottom-20 z-20 px-5 h-11 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors lg:static">
        {saving ? "Saving..." : "Save"}
      </button>
    </form>
  );
}

type FailedEmailRow = { id: string; to: string; subject: string; error?: string | null; attempts: number; createdAt: string };

function FailedEmails({ token }: { token: string }) {
  const [rows, setRows] = useState<FailedEmailRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  function load() {
    api("/api/admin/failed-emails", token)
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => Array.isArray(data) && setRows(data))
      .catch(() => {});
  }
  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function resend(id: string) {
    setBusy(id);
    const res = await api(`/api/admin/failed-emails/${id}/resend`, token, { method: "POST" });
    setBusy(null);
    if (res.ok) {
      toast.success("Email resent");
      setRows((prev) => prev.filter((row) => row.id !== id));
    } else {
      const data = await res.json().catch(() => ({}));
      toast.error(data.error ?? "Could not resend email");
    }
  }

  async function remove(id: string) {
    setBusy(id);
    await api(`/api/admin/failed-emails/${id}`, token, { method: "DELETE" });
    setBusy(null);
    setRows((prev) => prev.filter((row) => row.id !== id));
  }

  return (
    <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
      <h3 className="font-display font-bold text-gray-900 dark:text-white mb-1">Failed Emails{rows.length ? ` (${rows.length})` : ""}</h3>
      <p className="text-xs text-gray-400 dark:text-slate-500 mb-4">Emails that could not be delivered after 3 attempts. Resend once SMTP is fixed.</p>
      {!rows.length ? (
        <p className="text-sm text-gray-400">No failed emails.</p>
      ) : (
        <div className="space-y-2">
          {rows.map((row) => (
            <div key={row.id} className="flex items-center justify-between gap-3 rounded-xl border border-gray-100 dark:border-white/6 px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-gray-800 dark:text-slate-200 truncate">{row.subject}</p>
                <p className="text-xs text-gray-400 truncate">
                  {row.to} - {new Date(row.createdAt).toLocaleString()}
                  {row.error ? ` - ${row.error}` : ""}
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button
                  type="button"
                  disabled={busy === row.id}
                  onClick={() => resend(row.id)}
                  className="h-8 px-3 text-xs font-semibold text-primary border border-primary/30 rounded-lg hover:bg-primary/5 disabled:opacity-50"
                >
                  Resend
                </button>
                <button
                  type="button"
                  disabled={busy === row.id}
                  onClick={() => remove(row.id)}
                  className="h-8 px-3 text-xs font-semibold text-danger border border-danger/30 rounded-lg hover:bg-danger/5 disabled:opacity-50"
                >
                  Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ==================== MEDIA LIBRARY ==================== */
type MediaItem = { id: string; url: string; filename: string; size: number; modifiedAt: string; altText?: string | null; title?: string | null; description?: string | null };

function MediaLibrary({ token }: { token: string }) {
  const [items, setItems] = useState<MediaItem[]>([]);
  const [mediaPage, setMediaPage] = useState(1);
  const [mediaHasMore, setMediaHasMore] = useState(false);
  const [mediaLoadingMore, setMediaLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [busy, setBusy] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const refresh = async (page = 1, append = false) => {
    const response = await api(`/api/admin/media?page=${page}&limit=40`, token);
    if (!response.ok) throw new Error((await response.json()).error ?? "Could not load media");
    const result = await response.json();
    setItems((current) => append ? [...current, ...result.items] : result.items); setMediaPage(page); setMediaHasMore(Boolean(result.hasMore));
  };
  useEffect(() => { refresh().catch((error) => toast.error(error.message)).finally(() => setLoading(false)); }, []);

  async function upload(event: FormEvent<HTMLInputElement>) {
    const input = event.currentTarget;
    const files = Array.from(input.files ?? []);
    if (!files.length) return;
    setUploading(true);
    try {
      for (const file of files) {
        const body = new FormData(); body.append("image", file);
        const response = await fetch(`${apiUrl}/api/admin/media`, { method: "POST", body, credentials: "same-origin" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? `Could not upload ${file.name}`);
      }
      await refresh(); toast.success(files.length === 1 ? "Image uploaded" : `${files.length} images uploaded`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Upload failed"); }
    finally { setUploading(false); input.value = ""; }
  }

  async function save(item: MediaItem) {
    setBusy(item.id);
    try {
      const response = await api(`/api/admin/media/${item.id}`, token, { method: "PATCH", body: JSON.stringify({ altText: item.altText || null, title: item.title || null, description: item.description || null }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error ?? "Could not save image details");
      setItems((all) => all.map((entry) => entry.id === item.id ? { ...entry, ...data } : entry)); toast.success("Image details saved");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not save image details"); }
    finally { setBusy(""); }
  }

  async function remove(item: MediaItem) {
    if (!window.confirm(`Permanently delete ${item.filename}? Any store content using this image will have its reference removed.`)) return;
    setBusy(item.id);
    try {
      const response = await api(`/api/admin/media/${item.id}`, token, { method: "DELETE" });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error ?? "Could not delete image"); }
      setItems((all) => all.filter((entry) => entry.id !== item.id)); setSelectedId(null); toast.success("Image and its store references deleted");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not delete image"); }
    finally { setBusy(""); }
  }

  async function copy(url: string) {
    try { await navigator.clipboard.writeText(url); toast.success("Image URL copied"); }
    catch { toast.error("Could not copy URL"); }
  }

  return <section className="space-y-5">
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/6 dark:bg-white/4 sm:p-5">
      <div><h2 className="font-display text-xl font-bold text-gray-900 dark:text-white">Media Library</h2><p className="mt-1 text-sm text-gray-500 dark:text-slate-400">{selectedId ? "Image details" : `${items.length} images`}</p></div>
      <div className="flex items-center gap-2">{selectedId && <button type="button" onClick={() => setSelectedId(null)} className="h-10 rounded-xl border border-gray-200 px-3 text-sm font-semibold dark:border-white/10">← All images</button>}<label className={`inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl bg-primary px-3 text-sm font-bold text-white sm:px-4 ${uploading ? "pointer-events-none opacity-60" : ""}`}><FiUpload />{uploading ? "Uploading..." : "Upload"}<input type="file" accept="image/*" multiple className="hidden" onChange={upload} disabled={uploading} /></label></div>
    </div>
    {loading ? <p className="p-8 text-center text-sm text-gray-500">Loading media...</p> : !items.length ? <div className="rounded-2xl border border-dashed border-gray-300 p-12 text-center text-sm text-gray-500 dark:border-white/10">No images yet. Upload an image here or add one while editing a product.</div> :
      <div className={selectedId ? "grid grid-cols-1 gap-4" : "grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 md:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6"}>{items.filter((item) => !selectedId || item.id === selectedId).map((item) => <article key={item.id} onClick={() => !selectedId && setSelectedId(item.id)} onKeyDown={(event) => { if (!selectedId && (event.key === "Enter" || event.key === " ")) setSelectedId(item.id); }} role="button" tabIndex={0} className={`overflow-hidden border border-gray-100 bg-white dark:border-white/6 dark:bg-white/4 ${selectedId ? "rounded-2xl" : "aspect-square cursor-pointer rounded-xl p-1.5 transition hover:border-primary hover:shadow-md focus:outline-none focus:ring-2 focus:ring-primary sm:rounded-2xl sm:p-2"}`}>
        <div className={selectedId ? "grid min-w-0 grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(280px,0.9fr)]" : "h-full w-full"}>
          <div className={`flex items-center justify-center bg-gray-50 dark:bg-black/20 ${selectedId ? "min-h-56 p-4 sm:min-h-80" : "h-full w-full rounded-lg p-1"}`}><img src={item.url} alt={selectedId ? item.altText || item.filename : ""} loading="lazy" className={selectedId ? "max-h-[55vh] max-w-full rounded-lg object-contain" : "h-full w-full rounded-lg object-contain"} /></div>
          <div className={`${selectedId ? "space-y-3 p-4 sm:p-6" : "hidden"}`}>
            <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="truncate text-sm font-bold text-gray-800 dark:text-slate-100" title={item.filename}>{item.filename}</p><p className="text-xs text-gray-400">{(item.size / 1024).toFixed(1)} KB - {new Date(item.modifiedAt).toLocaleDateString()}</p></div><button type="button" onClick={() => remove(item)} disabled={busy === item.id} aria-label="Delete image" className="rounded-lg p-2 text-rose-500 hover:bg-rose-50 disabled:opacity-50"><FiTrash2 /></button></div>
            <div className="flex gap-2"><input readOnly value={item.url} className="min-w-0 flex-1 rounded-lg border border-gray-200 bg-gray-50 px-2 py-2 text-xs text-gray-600 dark:border-white/10 dark:bg-black/20 dark:text-slate-300" /><button type="button" onClick={() => copy(item.url)} title="Copy image URL" className="rounded-lg border border-gray-200 px-3 text-primary hover:bg-primary/5 dark:border-white/10"><FiCopy /></button></div>
            <Input labelPlacement="outside" size="sm" label="Title" value={item.title ?? ""} onValueChange={(value) => setItems((all) => all.map((entry) => entry.id === item.id ? { ...entry, title: value } : entry))} />
            <Input labelPlacement="outside" size="sm" label="Alt text" value={item.altText ?? ""} onValueChange={(value) => setItems((all) => all.map((entry) => entry.id === item.id ? { ...entry, altText: value } : entry))} />
            <Textarea size="sm" label="Description" minRows={2} value={item.description ?? ""} onValueChange={(value) => setItems((all) => all.map((entry) => entry.id === item.id ? { ...entry, description: value } : entry))} />
            <button type="button" onClick={() => save(item)} disabled={busy === item.id} className="h-9 rounded-lg bg-primary px-4 text-xs font-bold text-white disabled:opacity-50">{busy === item.id ? "Saving..." : "Save details"}</button>
          </div>
        </div>
      </article>)}</div>}
    {mediaHasMore && <button type="button" disabled={mediaLoadingMore} onClick={async () => { setMediaLoadingMore(true); try { await refresh(mediaPage + 1, true); } catch (error) { toast.error(error instanceof Error ? error.message : "Could not load media"); } finally { setMediaLoadingMore(false); } }} className="min-h-11 w-full rounded-xl border text-sm font-semibold">{mediaLoadingMore ? "Loading…" : "Load more media"}</button>}
  </section>;
}

/* ==================== STORAGE ==================== */
function StorageSettings({ save, saving, configured, storage }: {
  save: (payload: object) => Promise<void>;
  saving: boolean;
  configured: boolean;
  storage: NonNullable<Config["storageConfig"]> | undefined;
}) {
  const [provider, setProvider] = useState<"local" | "hostinger-object-storage">(storage?.provider === "hostinger-object-storage" ? "hostinger-object-storage" : "local");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const f = new FormData(event.currentTarget);
    const payload =
      provider === "local"
        ? { storageConfig: { provider: "local", folderPath: f.get("folderPath"), publicBaseUrl: f.get("publicBaseUrl") } }
        : {
            storageConfig: {
              provider: "hostinger-object-storage",
              endpoint: f.get("endpoint"),
              region: f.get("region"),
              bucket: f.get("bucket"),
              accessKeyId: f.get("accessKeyId"),
              secretAccessKey: f.get("secretAccessKey"),
              publicBaseUrl: f.get("objPublicUrl") || undefined,
            },
          };
    save(payload);
  }

  return (
    <form onSubmit={submit} className="space-y-6 max-w-3xl">
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-3">Image Storage</h3>
        <p className="text-xs text-gray-400 dark:text-slate-500 mb-5">
          Configure public folder paths or Object Storage for product images. {configured && <span className="text-emerald font-bold">Active ✓</span>}
        </p>

        <div className="flex items-center justify-between py-3 border-b border-gray-100 dark:border-white/6 mb-5">
          <div>
            <p className="text-sm font-medium text-gray-800 dark:text-slate-200">Use Object Storage</p>
            <p className="text-xs text-gray-400 dark:text-slate-500">Switch to S3 compatible object storage endpoint.</p>
          </div>
          <Switch isSelected={provider === "hostinger-object-storage"} onValueChange={(v) => setProvider(v ? "hostinger-object-storage" : "local")} color="primary" />
        </div>

        {provider === "local" ? (
          <div className="grid grid-cols-1 gap-4">
            <Input labelPlacement="outside" isRequired name="folderPath" label="Absolute Upload Folder Path" placeholder="/home/hosting-user/domains/your-domain/uploads/products" defaultValue={storage?.folderPath ?? ""} description="Choose a writable persistent folder in your hosting control panel, outside the app deployment folder." />
            <p className="text-xs text-gray-500 dark:text-slate-400">Use a writable absolute folder outside public_html and the app deployment folder, so deploys do not replace uploaded images.</p>
            <Input labelPlacement="outside" isRequired type="url" name="publicBaseUrl" label="Public Base URL" placeholder="https://your-domain.com/uploads/products" defaultValue={storage?.publicBaseUrl ?? ""} description="Public HTTPS URL for uploaded images; must end in /uploads/products." />
            <p className="text-xs text-gray-500 dark:text-slate-400">Use this site&apos;s HTTPS URL ending in /uploads/products. The app serves files from the absolute folder above.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Input labelPlacement="outside" className="sm:col-span-2" type="url" name="endpoint" label="Endpoint URL" defaultValue={storage?.endpoint ?? ""} description="Copy the S3-compatible endpoint from your object storage console." />
            <Input labelPlacement="outside" name="region" label="Region" defaultValue={storage?.region ?? ""} description="Use the region shown for the bucket." />
            <Input labelPlacement="outside" name="bucket" label="Bucket Name" defaultValue={storage?.bucket ?? ""} description="Enter the exact bucket name from the storage console." />
            <Input labelPlacement="outside" name="accessKeyId" label="Access Key ID" defaultValue={storage?.accessKeyId ?? ""} description="Create or copy an access key in storage access management." />
            <SecretRevealInput name="secretAccessKey" label="Secret Access Key" scope="storage" field="secretAccessKey" saved={storage?.secretAccessKey} />
            <Input labelPlacement="outside" type="url" name="objPublicUrl" label="Public Base URL (Optional)" defaultValue={storage?.publicBaseUrl ?? ""} description="Public URL configured for this bucket, if enabled." />
          </div>
        )}

        <button type="submit" className="mt-6 px-5 h-10 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors">
          {saving ? "Saving..." : "Save Storage Settings"}
        </button>
      </div>
    </form>
  );
}

/* ==================== CHECKOUT FORM ==================== */
type CheckoutFieldEditor = { enabled: boolean; required: boolean; label: string; placeholder: string; width: "half" | "full" };
const DEFAULT_CHECKOUT_FORM: Record<string, CheckoutFieldEditor> = {
  name: { enabled: true, required: true, label: "নাম", placeholder: "আপনার নাম লিখুন", width: "full" },
  phone: { enabled: true, required: true, label: "মোবাইল নাম্বার দিন", placeholder: "মোবাইল নাম্বার দিন", width: "full" },
  email: { enabled: false, required: false, label: "ইমেইল (ঐচ্ছিক)", placeholder: "you@example.com", width: "full" },
  address: { enabled: true, required: true, label: "সম্পূর্ণ ঠিকানা", placeholder: "সম্পূর্ণ ঠিকানা", width: "full" },
  district: { enabled: true, required: true, label: "জেলা", placeholder: "জেলার নাম", width: "full" },
  division: { enabled: true, required: true, label: "বিভাগ", placeholder: "বিভাগের নাম", width: "full" },
};
const CHECKOUT_KEYS = ["name", "phone", "email", "address", "district", "division"];
const CHECKOUT_HINTS: Record<string, string> = {
  email: "Shown only when enabled. Customers receive an order confirmation email (requires SMTP).",
};

function CheckoutFormSettings({ save, saving, config }: { save: (payload: object) => Promise<void>; saving: boolean; config: Config }) {
  const [fields, setFields] = useState<Record<string, CheckoutFieldEditor>>(() => {
    const saved = config.checkoutForm ?? {};
    return Object.fromEntries(
      CHECKOUT_KEYS.map((key) => [key, { ...DEFAULT_CHECKOUT_FORM[key], ...(saved[key] ?? {}), width: saved[key]?.width ?? DEFAULT_CHECKOUT_FORM[key].width }]),
    );
  });
  const setField = (key: string, patch: Partial<CheckoutFieldEditor>) => setFields((f) => ({ ...f, [key]: { ...f[key], ...patch } }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    save({
      checkoutForm: Object.fromEntries(
        CHECKOUT_KEYS.map((key) => [
          key,
          { enabled: fields[key].enabled, required: fields[key].required, label: fields[key].label, placeholder: fields[key].placeholder, width: fields[key].width },
        ]),
      ),
    });
  }

  return (
    <form onSubmit={submit} className="space-y-6 max-w-3xl">
      <div className="bg-white dark:bg-white/4 rounded-2xl border border-gray-100 dark:border-white/6 p-6">
        <h3 className="font-display font-bold text-gray-900 dark:text-white mb-3">Checkout Form Fields</h3>
        <p className="text-xs text-gray-400 dark:text-slate-500 mb-5">
          Turn fields on/off, set which are required, change the label &amp; placeholder, and choose the width of each field — Half puts two fields on one line (like name + mobile), Full stretches it across the whole line. Disabled fields are hidden on checkout.
        </p>

        {CHECKOUT_KEYS.map((key) => (
          <div key={key} className="pb-6 border-b border-gray-100 dark:border-white/6 last:border-0" style={{ opacity: fields[key].enabled ? 1 : 0.55 }}>
            <div className="flex items-center justify-between mb-3">
              <div>
                <p className="text-sm font-medium text-gray-800 dark:text-slate-200">
                  {key.charAt(0).toUpperCase() + key.slice(1)} field
                </p>
                {CHECKOUT_HINTS[key] && <p className="text-xs text-gray-400 dark:text-slate-500 mt-1">{CHECKOUT_HINTS[key]}</p>}
              </div>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
                <span className="flex items-center gap-2 text-xs text-gray-500 dark:text-slate-400">
                  Width
                  <span className="flex overflow-hidden rounded-lg border border-gray-200 dark:border-white/10">
                    {(["half", "full"] as const).map((w) => (
                      <button key={w} type="button" onClick={() => setField(key, { width: w })}
                        style={{ height: "auto", whiteSpace: "nowrap", lineHeight: 1.2 }}
                        className={`px-2.5 py-1 text-xs font-semibold transition ${fields[key].width === w ? "bg-violet-600 text-white" : "bg-white text-gray-500 hover:bg-violet-50 dark:bg-transparent dark:text-slate-400"}`}>
                        {w === "half" ? "Half ½" : "Full 1/1"}
                      </button>
                    ))}
                  </span>
                </span>
                <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-slate-400">
                  Required
                  <Switch size="sm" isSelected={fields[key].required} onValueChange={(v) => setField(key, { required: v })} color="primary" />
                </label>
                <label className="flex items-center gap-2 text-xs text-gray-500 dark:text-slate-400">
                  Show
                  <Switch size="sm" isSelected={fields[key].enabled} onValueChange={(v) => setField(key, { enabled: v })} color="primary" />
                </label>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input labelPlacement="outside" label="Label" value={fields[key].label} onValueChange={(v) => setField(key, { label: v })} />
              <Input labelPlacement="outside" label="Placeholder" value={fields[key].placeholder} onValueChange={(v) => setField(key, { placeholder: v })} />
            </div>
          </div>
        ))}

        <button type="submit" className="mt-6 px-5 h-10 bg-primary text-white text-sm font-bold font-display rounded-xl hover:bg-primary-dark transition-colors">
          {saving ? "Saving..." : "Save Checkout Form"}
        </button>
      </div>
    </form>
  );
}
