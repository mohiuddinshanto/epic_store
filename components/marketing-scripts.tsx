"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { emitMeta, trackMeta } from "../lib/meta-events";
import { tiktokEventProperties } from "../lib/tiktok-content";

export type PublicTrackingSettings = {
  googleSiteVerification?: string | null; fbDomainVerification?: string | null;
  gtmEnabled?: boolean; gtmHeaderScript?: string | null; gtmDataLayerEnabled?: boolean;
  advancedGtmEnabled?: boolean; advancedGtmHeaderScript?: string | null; advancedGtmScriptUrl?: string | null; advancedGtmQueryParam?: string | null; advancedGtmBodyScript?: string | null;
  gaEnabled?: boolean; gaMeasurementId?: string | null;
  gaFirePurchaseFromAdmin?: boolean;
  metaEnabled?: boolean; metaPixelId?: string | null; metaFireBrowserEvents?: boolean; metaSendServerEvents?: boolean; metaFirePurchaseFromAdmin?: boolean;
  tiktokEnabled?: boolean; tiktokPixelId?: string | null; tiktokFireBrowserEvents?: boolean; tiktokSendServerEvents?: boolean; tiktokFirePurchaseFromAdmin?: boolean;
  clarityEnabled?: boolean; clarityProjectId?: string | null;
};

function scriptBody(value?: string | null) {
  return (value ?? "").replace(/<script\b[^>]*>/gi, "").replace(/<\/script>/gi, "").trim();
}

function EventBridge({ settings }: { settings: PublicTrackingSettings }) {
  const pathname = usePathname();
  const lastPath = useRef<string | null>(null);
  const meta = settings.metaEnabled && settings.metaFireBrowserEvents && Boolean(settings.metaPixelId);
  const ga = settings.gaEnabled && Boolean(settings.gaMeasurementId);
  const tiktok = settings.tiktokEnabled && settings.tiktokFireBrowserEvents && Boolean(settings.tiktokPixelId);
  useEffect(() => {
    if (!meta && !ga && !tiktok && !settings.metaSendServerEvents && !settings.tiktokSendServerEvents) return;
    const fbclid = meta ? new URLSearchParams(window.location.search).get("fbclid") : null;
    if (fbclid && !document.cookie.split("; ").some(cookie => cookie.startsWith("_fbc="))) document.cookie = `_fbc=${encodeURIComponent(`fb.1.${Date.now()}.${fbclid}`)}; Max-Age=7776000; Path=/; SameSite=Lax`;
    const ttclid = new URLSearchParams(window.location.search).get("ttclid");
    if (ttclid && !document.cookie.split("; ").some((cookie) => cookie.startsWith("ttclid="))) {
      document.cookie = `ttclid=${encodeURIComponent(ttclid)}; Max-Age=7776000; Path=/; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`;
    }
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ name: string; id: string; data?: Record<string, unknown>; serverUserData?: { email?: string; phone?: string } }>).detail;
      if (!detail?.name) return;
      const data = detail.data ?? {};
      const w = window as typeof window & { gtag?: (...args: unknown[]) => void; ttq?: { track?: (name: string, data?: Record<string, unknown>, options?: { event_id?: string }) => void; page?: () => void } };
      if (meta && !(detail.name === "Purchase" && settings.metaFirePurchaseFromAdmin)) trackMeta(detail.name, data, detail.id);
      const gaNames: Record<string, string> = { PageView: "page_view", ViewContent: "view_item", AddToCart: "add_to_cart", InitiateCheckout: "begin_checkout", Purchase: "purchase" };
      const ttNames: Record<string, string> = { PageView: "PageView", ViewContent: "ViewContent", AddToCart: "AddToCart", InitiateCheckout: "InitiateCheckout", Purchase: "CompletePayment" };
      if (ga && w.gtag && !(detail.name === "Purchase" && settings.gaFirePurchaseFromAdmin)) {
        const items = Array.isArray(data.contents) ? data.contents.map(item => { const row = item as { id?: string; quantity?: number; item_price?: number }; return { item_id: row.id, quantity: row.quantity, price: row.item_price }; }) : undefined;
        w.gtag("event", gaNames[detail.name] ?? detail.name, { ...data, ...(items ? { items } : {}), event_id: detail.id });
      }
      if (tiktok && w.ttq && ttNames[detail.name] && !(detail.name === "Purchase" && settings.tiktokFirePurchaseFromAdmin)) w.ttq.track?.(ttNames[detail.name], tiktokEventProperties(data), { event_id: detail.id });
      const cookies = document.cookie.split("; ");
      const getCookie = (name: string) => {
        const value = cookies.find(cookie => cookie.startsWith(`${name}=`))?.slice(name.length + 1);
        if (!value) return undefined;
        try { return decodeURIComponent(value); } catch { return value; }
      };
      const payload = { event_name: detail.name, event_id: detail.id, event_source_url: window.location.href, event_data: data, fbp: getCookie("_fbp"), fbc: getCookie("_fbc"), ttclid: getCookie("ttclid"), ttp: getCookie("_ttp"), ...detail.serverUserData };
      if (settings.metaSendServerEvents) fetch("/api/tracking/meta-event", { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true, body: JSON.stringify(payload) }).catch(() => {});
      if (settings.tiktokSendServerEvents) fetch("/api/tracking/tiktok-event", { method: "POST", headers: { "Content-Type": "application/json" }, keepalive: true, body: JSON.stringify(payload) }).catch(() => {});
    };
    window.addEventListener("store:meta-event", onEvent);
    return () => window.removeEventListener("store:meta-event", onEvent);
  }, [meta, ga, tiktok, settings.metaSendServerEvents, settings.tiktokSendServerEvents]);
  useEffect(() => {
    if (!pathname || lastPath.current === pathname) return;
    lastPath.current = pathname;
    const normalizedPath = pathname.replace(/\/+$/, "") || "/";
    if (normalizedPath.startsWith("/admin") || normalizedPath.startsWith("/onboarding") || normalizedPath === "/checkout") return;
    emitMeta("PageView");
  }, [pathname]);
  return null;
}

export function MarketingScripts({ settings }: { settings?: PublicTrackingSettings | null }) {
  if (!settings) return null;
  const gaId = /^G-[A-Z0-9]+$/i.test(settings.gaMeasurementId ?? "") ? settings.gaMeasurementId : undefined;
  const metaId = /^\d{5,20}$/.test(settings.metaPixelId ?? "") ? settings.metaPixelId : undefined;
  const tiktokId = /^[A-Z0-9]{5,30}$/i.test(settings.tiktokPixelId ?? "") ? settings.tiktokPixelId : undefined;
  const clarityId = /^[A-Z0-9]{4,32}$/i.test(settings.clarityProjectId ?? "") ? settings.clarityProjectId : undefined;
  const ga = Boolean(settings.gaEnabled && gaId);
  const meta = Boolean(settings.metaEnabled && settings.metaFireBrowserEvents && metaId);
  const tiktok = Boolean(settings.tiktokEnabled && settings.tiktokFireBrowserEvents && tiktokId);
  const clarity = Boolean(settings.clarityEnabled && clarityId);
  const customUrl = settings.advancedGtmEnabled && settings.advancedGtmScriptUrl ? `${settings.advancedGtmScriptUrl}${settings.advancedGtmQueryParam ? `${settings.advancedGtmScriptUrl.includes("?") ? "&" : "?"}${settings.advancedGtmQueryParam.replace(/^\?/, "")}` : ""}` : "";
  return <>
    {settings.gtmEnabled && settings.gtmDataLayerEnabled ? <Script id="store-data-layer" strategy="beforeInteractive">{"window.dataLayer=window.dataLayer||[];"}</Script> : null}
    {settings.gtmEnabled && scriptBody(settings.gtmHeaderScript) ? <Script id="gtm-header-config" strategy="afterInteractive" dangerouslySetInnerHTML={{ __html: scriptBody(settings.gtmHeaderScript) }} /> : null}
    {settings.advancedGtmEnabled && scriptBody(settings.advancedGtmHeaderScript) ? <Script id="gtm-advanced-header" strategy="afterInteractive" dangerouslySetInnerHTML={{ __html: scriptBody(settings.advancedGtmHeaderScript) }} /> : null}
    {customUrl ? <Script id="gtm-advanced-src" src={customUrl} strategy="afterInteractive" /> : null}
    {ga ? <><Script src={`https://www.googletagmanager.com/gtag/js?id=${gaId}`} strategy="beforeInteractive" /><Script id="ga4-init" strategy="beforeInteractive">{`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${gaId}',{send_page_view:false});`}</Script></> : null}
    {meta ? <Script id="meta-pixel-init" strategy="beforeInteractive">{`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${metaId}');`}</Script> : null}
    {tiktok ? <Script id="tiktok-pixel-init" strategy="beforeInteractive">{`!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"];ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.load=function(e,n){var r="https://analytics.tiktok.com/i18n/pixel/events.js";ttq._i=ttq._i||{};ttq._i[e]=[];ttq._i[e]._u=r;ttq._t=ttq._t||{};ttq._t[e]=+new Date;ttq._o=ttq._o||{};ttq._o[e]=n||{};var o=d.createElement("script");o.type="text/javascript";o.async=!0;o.src=r+"?sdkid="+e+"&lib="+t;var a=d.getElementsByTagName("script")[0];a.parentNode.insertBefore(o,a)};ttq.load('${tiktokId}');}(window,document,'ttq');`}</Script> : null}
    {settings.advancedGtmEnabled && scriptBody(settings.advancedGtmBodyScript) ? <Script id="gtm-body-config" strategy="afterInteractive" dangerouslySetInnerHTML={{ __html: scriptBody(settings.advancedGtmBodyScript) }} /> : null}
    {clarity ? <Script id="clarity-init" strategy="afterInteractive">{`(function(c,l,a,r,i,t,y){c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y)})(window,document,"clarity","script","${clarityId}");`}</Script> : null}
    <EventBridge settings={settings} />
  </>;
}
