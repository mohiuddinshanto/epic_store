export type OrderSourceTouch = {
  landingPage?: string;
  referrer?: string;
  capturedAt?: number;
  clickIdType?: "ttclid" | "gclid" | "gbraid" | "wbraid" | "fbclid";
  clickIdValue?: string;
  inAppBrowser?: boolean;
  inAppSource?: "Facebook" | "Instagram" | "TikTok";
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  utmId?: string;
  utmPlacement?: string;
  siteSource?: string;
};

export type OrderSourceSnapshot = {
  version: 1;
  source: string;
  medium: string;
  campaign: string | null;
  campaignId: string | null;
  adSet: string | null;
  ad: string | null;
  placement: string | null;
  clickIdType: OrderSourceTouch["clickIdType"] | null;
  clickIdValue: string | null;
  referrer: string | null;
  landingPage: string | null;
  inAppBrowser: boolean;
  facebookPaidEligible: boolean;
  isNonDirect: boolean;
  isManual: boolean;
  firstTouch: OrderSourceTouch | null;
  lastNonDirectTouch: OrderSourceTouch | null;
};

export type OrderSourceCapture = {
  currentTouch?: OrderSourceTouch | null;
  firstTouch?: OrderSourceTouch | null;
  lastNonDirectTouch?: OrderSourceTouch | null;
};

export function orderSourceColumns(snapshot: OrderSourceSnapshot) {
  return {
    source: snapshot.source,
    medium: snapshot.medium,
    campaign: snapshot.campaign,
    adContent: snapshot.ad,
    placement: snapshot.placement,
    clickIdType: snapshot.clickIdType,
  };
}

export function orderSourceFromStored(
  columns: { source?: string | null; medium?: string | null; campaign?: string | null; adContent?: string | null; placement?: string | null; clickIdType?: string | null },
  raw: unknown,
): Partial<OrderSourceSnapshot> | undefined {
  const fallback = raw && typeof raw === "object" ? raw as Partial<OrderSourceSnapshot> : {};
  const source = columns.source ?? fallback.source;
  if (!source) return undefined;
  return {
    ...fallback,
    source,
    medium: columns.medium ?? fallback.medium,
    campaign: columns.campaign ?? fallback.campaign,
    ad: columns.adContent ?? fallback.ad,
    placement: columns.placement ?? fallback.placement,
    clickIdType: (columns.clickIdType ?? fallback.clickIdType) as OrderSourceSnapshot["clickIdType"],
  };
}

const CLICK_ID_PRIORITY = ["ttclid", "gclid", "gbraid", "wbraid", "fbclid"] as const;
const MAX_TOUCH_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const STORAGE_KEY = "epic-order-source-v1";
const COOKIE_KEY = "epic_order_source";

function clean(value: unknown, limit = 2048): string | undefined {
  if (typeof value !== "string") return undefined;
  const result = value.trim().slice(0, limit);
  return result || undefined;
}

function sourceFromUtm(value?: string): string | undefined {
  const source = value?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (!source) return undefined;
  if (["ig", "instagram"].includes(source)) return "Instagram";
  if (["fb", "facebook", "meta", "metaads"].includes(source)) return "Facebook";
  if (["tt", "tiktok", "musically", "bytedance"].includes(source)) return "TikTok";
  if (["google", "adwords", "googleads"].includes(source)) return "Google";
  if (["youtube", "yt"].includes(source)) return "YouTube";
  if (["whatsapp", "wa"].includes(source)) return "WhatsApp";
  return undefined;
}

function classifyReferrer(referrer?: string, landingPage?: string): { source: string; medium: string } | undefined {
  if (!referrer) return undefined;
  try {
    const url = new URL(referrer);
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (landingPage) {
      try {
        if (new URL(landingPage).hostname.toLowerCase() === url.hostname.toLowerCase()) return undefined;
      } catch { /* Ignore an invalid landing URL. */ }
    }
    if (host === "facebook.com" || host.endsWith(".facebook.com") || host === "fb.com" || host.endsWith(".fb.com")) return { source: "Facebook", medium: "Referral" };
    if (host === "instagram.com" || host.endsWith(".instagram.com")) return { source: "Instagram", medium: "Referral" };
    if (host === "tiktok.com" || host.endsWith(".tiktok.com")) return { source: "TikTok", medium: "Referral" };
    if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") return { source: "YouTube", medium: "Referral" };
    if (host === "wa.me" || host.endsWith(".wa.me") || host === "whatsapp.com" || host.endsWith(".whatsapp.com")) return { source: "WhatsApp", medium: "Referral" };
    if (/(^|\.)google\.[a-z.]+$/.test(host)) return { source: "Google", medium: "Organic" };
    return { source: "Other website", medium: "Referral" };
  } catch {
    return undefined;
  }
}

function inAppFromUserAgent(userAgent?: string): OrderSourceTouch["inAppSource"] | undefined {
  const ua = userAgent?.toLowerCase() ?? "";
  if (/fban|fbav|fb_iab|messenger/.test(ua)) return "Facebook";
  if (/instagram/.test(ua)) return "Instagram";
  if (/musical_ly|tiktok|bytedance/.test(ua)) return "TikTok";
  return undefined;
}

function sourceForTouch(touch: OrderSourceTouch | null | undefined, userAgent?: string) {
  const value = touch ?? {};
  const clickIds: Partial<Record<(typeof CLICK_ID_PRIORITY)[number], string>> = {};
  if (value.clickIdType && value.clickIdValue) clickIds[value.clickIdType] = value.clickIdValue;
  for (const key of CLICK_ID_PRIORITY) {
    if (!clickIds[key]) continue;
    if (key === "ttclid") return { source: "TikTok", medium: "Paid", detectionSignal: key, isNonDirect: true, clickIdType: key, clickIdValue: clickIds[key], facebookPaidEligible: false };
    if (key === "gclid" || key === "gbraid" || key === "wbraid") return { source: "Google", medium: "Paid", detectionSignal: key, isNonDirect: true, clickIdType: key, clickIdValue: clickIds[key], facebookPaidEligible: false };
    return { source: "Facebook", medium: "Facebook", detectionSignal: key, isNonDirect: true, clickIdType: key, clickIdValue: clickIds[key], facebookPaidEligible: true };
  }

  const appSource = value.inAppSource ?? inAppFromUserAgent(userAgent);
  if ((value.inAppBrowser || appSource) && appSource) {
    return { source: appSource, medium: appSource === "Facebook" ? "Facebook" : "Social", detectionSignal: "in-app browser", isNonDirect: true, clickIdType: null, clickIdValue: null, facebookPaidEligible: appSource === "Facebook" };
  }
  const referrerSource = classifyReferrer(value.referrer, value.landingPage);
  if (referrerSource) return { ...referrerSource, detectionSignal: "referrer", isNonDirect: true, clickIdType: null, clickIdValue: null, facebookPaidEligible: false };

  const utmSource = sourceFromUtm(value.siteSource) ?? sourceFromUtm(value.utmSource);
  if (utmSource) return { source: utmSource, medium: clean(value.utmMedium, 100) ?? "Campaign", detectionSignal: "utm", isNonDirect: true, clickIdType: null, clickIdValue: null, facebookPaidEligible: utmSource === "Facebook" };
  if (value.utmSource || value.siteSource || value.utmMedium || value.utmCampaign || value.utmContent || value.utmTerm || value.utmId || value.utmPlacement) {
    return { source: "Other website", medium: clean(value.utmMedium, 100) ?? "Campaign", detectionSignal: "utm", isNonDirect: true, clickIdType: null, clickIdValue: null, facebookPaidEligible: false };
  }
  return { source: "Direct", medium: "Direct", detectionSignal: "direct", isNonDirect: false, clickIdType: null, clickIdValue: null, facebookPaidEligible: false };
}

export function normalizeOrderSource(input: OrderSourceCapture, options: { userAgent?: string; manual?: boolean; now?: number } = {}): OrderSourceSnapshot {
  const now = options.now ?? Date.now();
  const currentTouch = input.currentTouch ?? null;
  const current = sourceForTouch(currentTouch, options.userAgent);
  const priorTouch = input.lastNonDirectTouch ?? null;
  const priorIsFresh = priorTouch && (!priorTouch.capturedAt || now - priorTouch.capturedAt <= MAX_TOUCH_AGE_MS);
  const prior = priorIsFresh ? sourceForTouch(priorTouch, options.userAgent) : null;
  const effectiveTouch = current.isNonDirect ? currentTouch : prior?.isNonDirect ? priorTouch : currentTouch;
  const effective = current.isNonDirect ? current : prior?.isNonDirect ? prior : current;
  const firstTouch = input.firstTouch ?? (effective.isNonDirect ? effectiveTouch : currentTouch);
  const lastNonDirectTouch = current.isNonDirect ? currentTouch : priorIsFresh ? priorTouch : null;
  const isManual = Boolean(options.manual);

  if (isManual) {
    return { version: 1, source: "Manual", medium: "Manual", campaign: null, campaignId: null, adSet: null, ad: null, placement: null, clickIdType: null, clickIdValue: null, referrer: null, landingPage: null, inAppBrowser: false, facebookPaidEligible: false, isNonDirect: false, isManual: true, firstTouch: null, lastNonDirectTouch: null };
  }

  const touch = effectiveTouch ?? {};
  const appSource = touch.inAppSource ?? inAppFromUserAgent(options.userAgent);
  const inAppBrowser = Boolean(touch.inAppBrowser || appSource);
  return {
    version: 1,
    source: effective.source,
    medium: effective.medium,
    campaign: clean(touch.utmCampaign, 500) ?? null,
    campaignId: clean(touch.utmId, 200) ?? null,
    adSet: clean(touch.utmTerm, 500) ?? null,
    ad: clean(touch.utmContent, 500) ?? null,
    placement: clean(touch.utmPlacement, 200) ?? null,
    clickIdType: effective.clickIdType ?? null,
    clickIdValue: clean(effective.clickIdValue, 1000) ?? null,
    referrer: clean(touch.referrer) ?? null,
    landingPage: clean(touch.landingPage) ?? null,
    inAppBrowser,
    facebookPaidEligible: effective.facebookPaidEligible,
    isNonDirect: effective.isNonDirect,
    isManual: false,
    firstTouch: firstTouch ?? null,
    lastNonDirectTouch,
  };
}

function readStoredCapture(): OrderSourceCapture {
  try {
    const local = localStorage.getItem(STORAGE_KEY);
    if (local) return JSON.parse(local) as OrderSourceCapture;
  } catch { /* Try the first-party cookie fallback. */ }
  try {
    const cookie = document.cookie.split("; ").find((part) => part.startsWith(`${COOKIE_KEY}=`))?.slice(COOKIE_KEY.length + 1);
    if (cookie) return JSON.parse(decodeURIComponent(cookie)) as OrderSourceCapture;
  } catch { /* Start a fresh capture if both stores are unavailable. */ }
  return {};
}

export function readOrderSourceCapture(): OrderSourceCapture {
  if (typeof window === "undefined") return {};
  const stored = readStoredCapture();
  const last = stored.lastNonDirectTouch;
  if (last?.capturedAt && Date.now() - last.capturedAt > MAX_TOUCH_AGE_MS) return { currentTouch: stored.currentTouch, firstTouch: stored.firstTouch };
  return stored;
}

export function captureOrderSourceTouch(href: string, referrer: string, userAgent: string): void {
  if (typeof window === "undefined") return;
  const url = new URL(href);
  const params = url.searchParams;
  let clickIdType: OrderSourceTouch["clickIdType"];
  let clickIdValue: string | undefined;
  for (const key of CLICK_ID_PRIORITY) {
    const candidate = clean(params.get(key), 1000);
    if (candidate) { clickIdType = key; clickIdValue = candidate; break; }
  }
  const inAppSource = inAppFromUserAgent(userAgent);
  const touch: OrderSourceTouch = {
    landingPage: href.slice(0, 2048),
    referrer: clean(referrer),
    capturedAt: Date.now(),
    ...(clickIdType && clickIdValue ? { clickIdType, clickIdValue } : {}),
    ...(inAppSource ? { inAppBrowser: true, inAppSource } : {}),
    ...(clean(params.get("utm_source"), 200) ? { utmSource: clean(params.get("utm_source"), 200) } : {}),
    ...(clean(params.get("utm_medium"), 100) ? { utmMedium: clean(params.get("utm_medium"), 100) } : {}),
    ...(clean(params.get("utm_campaign"), 500) ? { utmCampaign: clean(params.get("utm_campaign"), 500) } : {}),
    ...(clean(params.get("utm_content"), 500) ? { utmContent: clean(params.get("utm_content"), 500) } : {}),
    ...(clean(params.get("utm_term"), 500) ? { utmTerm: clean(params.get("utm_term"), 500) } : {}),
    ...(clean(params.get("utm_id"), 200) ? { utmId: clean(params.get("utm_id"), 200) } : {}),
    ...(clean(params.get("utm_placement"), 200) ? { utmPlacement: clean(params.get("utm_placement"), 200) } : {}),
    ...(clean(params.get("site_source"), 100) ? { siteSource: clean(params.get("site_source"), 100) } : {}),
  };
  const capture = readStoredCapture();
  const classification = sourceForTouch(touch, userAgent);
  const next: OrderSourceCapture = {
    currentTouch: touch,
    firstTouch: capture.firstTouch ?? touch,
    lastNonDirectTouch: classification.isNonDirect ? touch : capture.lastNonDirectTouch,
  };
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* The cookie fallback remains available. */ }
  try {
    const value = encodeURIComponent(JSON.stringify(next));
    if (value.length < 3800) document.cookie = `${COOKIE_KEY}=${value}; Max-Age=${MAX_TOUCH_AGE_MS / 1000}; Path=/; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
  } catch { /* Attribution remains best-effort when cookies are blocked. */ }
}

export function displayOrderSourceMedium(source: Partial<OrderSourceSnapshot> | undefined, treatFacebookAsPaid: boolean): string {
  if (!source?.source) return "Unknown";
  if (treatFacebookAsPaid && source.source === "Facebook" && source.facebookPaidEligible) return "Paid";
  return source.medium || "Direct";
}
