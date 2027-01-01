"use client";

import { Button, Input, Switch, Textarea } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import toast from "react-hot-toast";

const groups = [
  { tab: "Google (GTM / GA)", sections: [
    { name: "Google Tag Manager Configurations", fields: ["gtmEnabled", "gtmHeaderScript", "gtmDataLayerEnabled"] },
    { name: "Advanced Google Tag Manager Configurations", fields: ["advancedGtmEnabled", "advancedGtmHeaderScript", "advancedGtmScriptUrl", "advancedGtmQueryParam", "advancedGtmBodyScript"] },
    { name: "Google Analytics Configurations", fields: ["gaEnabled", "gaMeasurementId", "gaFirePurchaseFromAdmin", "gaPurchaseStatuses", "gaApiSecret"] },
  ] },
  { tab: "Facebook / Meta", sections: [
    { name: "Google Search Console", fields: ["googleSiteVerification"] },
    { name: "Facebook (Meta) Configurations", fields: ["fbDomainVerification"] },
    { name: "Facebook Conversion API Settings", fields: ["metaEnabled", "metaPixelId", "metaAccessToken", "metaTestEventCode", "metaSendServerEvents", "metaFireBrowserEvents", "metaFirePurchaseFromAdmin", "metaPurchaseStatuses"] },
  ] },
  { tab: "TikTok", sections: [
    { name: "TikTok Pixel and Events API", fields: ["tiktokEnabled", "tiktokPixelId", "tiktokAccessToken", "tiktokTestEventCode", "tiktokSendServerEvents", "tiktokFireBrowserEvents", "tiktokFirePurchaseFromAdmin", "tiktokPurchaseStatuses"] },
  ] },
  { tab: "Clarity", sections: [
    { name: "Microsoft Clarity", fields: ["clarityEnabled", "clarityProjectId"] },
  ] },
];
const statuses = ["PENDING", "HOLD", "CONFIRMED", "IN_COURIER", "SHIPPED", "DELIVERED", "CANCELLED"];
const statusLabels: Record<string, string> = { PENDING: "Pending", HOLD: "Hold", CONFIRMED: "Confirmed", IN_COURIER: "In Courier", SHIPPED: "Shipped", DELIVERED: "Delivered", CANCELLED: "Canceled" };
const labels: Record<string, string> = {
  googleSiteVerification: "Google Site Verification", fbDomainVerification: "FB Domain Verification meta-tag",
  gtmEnabled: "Status", gtmHeaderScript: "GTM Header Script", gtmDataLayerEnabled: "Enable Data Layer",
  advancedGtmEnabled: "Status", advancedGtmHeaderScript: "GTM Header Script", advancedGtmScriptUrl: "GTM Script URL", advancedGtmQueryParam: "GTM Query Param", advancedGtmBodyScript: "GTM Body Script",
  gaEnabled: "Status", gaMeasurementId: "Measurement ID", gaFirePurchaseFromAdmin: "Fire Purchase Event From admin", gaPurchaseStatuses: "Order statuses for purchase event", gaApiSecret: "GA4 API Secret (optional, Measurement Protocol)",
  metaEnabled: "Status", metaPixelId: "FB Meta Pixel Code/ID", metaAccessToken: "Conversion API token", metaTestEventCode: "Test Event Code", metaSendServerEvents: "Send Events Through Our Server", metaFireBrowserEvents: "Fire Browser Events", metaFirePurchaseFromAdmin: "Fire Purchase Event From admin", metaPurchaseStatuses: "Order statuses for firing purchase event",
  tiktokEnabled: "Status", tiktokPixelId: "TikTok Pixel ID", tiktokAccessToken: "Events API access token", tiktokTestEventCode: "Test Event Code", tiktokSendServerEvents: "Send Events Through Our Server", tiktokFireBrowserEvents: "Fire Browser Events", tiktokFirePurchaseFromAdmin: "Fire Purchase Event From admin", tiktokPurchaseStatuses: "Order statuses for purchase event",
  clarityEnabled: "Status", clarityProjectId: "Clarity Project ID",
};
const secretFields = new Set(["metaAccessToken", "tiktokAccessToken", "gaApiSecret"]);
const toggleFields = new Set(["gtmEnabled", "gtmDataLayerEnabled", "advancedGtmEnabled", "gaEnabled", "gaFirePurchaseFromAdmin", "metaEnabled", "metaSendServerEvents", "metaFireBrowserEvents", "metaFirePurchaseFromAdmin", "tiktokEnabled", "tiktokSendServerEvents", "tiktokFireBrowserEvents", "tiktokFirePurchaseFromAdmin", "clarityEnabled"]);
const textFields = new Set(["gtmHeaderScript", "advancedGtmHeaderScript", "advancedGtmBodyScript", "metaAccessToken", "tiktokAccessToken", "gaApiSecret"]);
type TrackingSettings = Record<string, string | boolean | string[] | null | undefined>;

export function TrackingSettingsTabs({ onSaved, onDirty }: { onSaved?: () => void; onDirty?: (dirty: boolean) => void }) {
  const [settings, setSettings] = useState<TrackingSettings>({});
  const [tab, setTab] = useState(groups[0].tab);
  const [section, setSection] = useState(groups[0].sections[0].name);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [fieldError, setFieldError] = useState("");
  const savedRef = useRef<TrackingSettings>({});

  useEffect(() => {
    fetch("/api/admin/settings/tracking").then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not load tracking settings");
      setSettings(data); savedRef.current = data;
    }).catch(error => toast.error(error.message || "Could not load tracking settings")).finally(() => setLoading(false));
  }, []);

  const activeTab = groups.find(item => item.tab === tab)!;
  const activeSection = activeTab.sections.find(item => item.name === section) ?? activeTab.sections[0];
  function markDirty() { setDirty(true); onDirty?.(true); }
  function discardIfConfirmed() { if (!dirty) return true; if (!window.confirm("Discard unsaved tracking changes?")) return false; setSettings(savedRef.current); setDirty(false); onDirty?.(false); setFieldError(""); return true; }
  function switchTab(next: string) { if (!discardIfConfirmed()) return; const group = groups.find(item => item.tab === next)!; setTab(next); setSection(group.sections[0].name); }
  async function save() {
    setSaving(true);
    const payload = Object.fromEntries(activeSection.fields.map(key => [key, settings[key]]));
    try {
      const response = await fetch("/api/admin/settings/tracking", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save tracking settings");
      const next = { ...data, ...Object.fromEntries(Object.entries(settings).filter(([key]) => !activeSection.fields.includes(key) && key !== "orderStatusOptions")) };
      setSettings(next); savedRef.current = next; setDirty(false); onDirty?.(false); setFieldError(""); onSaved?.(); toast.success("Tracking settings saved");
    } catch (error) { const message = error instanceof Error ? error.message : "Could not save tracking settings"; setFieldError(message); toast.error(message); }
    finally { setSaving(false); }
  }
  async function sendTestEvent(provider: "meta" | "tiktok" | "ga4") {
    if (provider === "meta" && (!settings.metaAccessToken || !settings.metaTestEventCode)) return toast.error("Save the Meta access token and Test Event Code first.");
    if (provider === "tiktok" && (!settings.tiktokAccessToken || !settings.tiktokTestEventCode)) return toast.error("Save the TikTok access token and Test Event Code first.");
    if (provider === "ga4" && (!settings.gaApiSecret || !settings.gaMeasurementId)) return toast.error("Save the GA4 Measurement ID and API Secret first.");
    const endpoint = provider === "meta" ? "meta-event" : provider === "tiktok" ? "tiktok-event" : "ga4-event";
    try {
      const response = await fetch(`/api/tracking/${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ event_name: "ViewContent", event_id: crypto.randomUUID(), event_source_url: window.location.href, event_data: { content_name: "Admin tracking test", value: 1, currency: "BDT" } }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Test event failed");
      if (!result.sent) throw new Error("Enable server events and save the provider ID, token, and test event code first.");
      if (!result.ok) throw new Error("Provider rejected the event. Check the ID, API token, and Test Event Code.");
      toast.success(`${provider.toUpperCase()} test event sent. Check its test/debug events panel.`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Test event failed"); }
  }

  function renderField(key: string) {
    const isStatusList = key.endsWith("PurchaseStatuses");
    const helper = key.includes("AccessToken") ? "Find this token in the integration's Events Manager API settings." : key === "gaApiSecret" ? "Find it under GA4 Admin → Data streams → Measurement Protocol API secrets." : key.includes("PixelId") || key === "gaMeasurementId" ? "Copy the ID from the matching web data stream or pixel settings." : key.includes("Script") || key === "advancedGtmScriptUrl" ? "Copy the container snippet or URL from Google Tag Manager Admin." : "Find this value in the matching integration settings in its provider dashboard.";
    const cell = (content: React.ReactNode) => <div key={key} className="grid grid-cols-1 sm:grid-cols-[240px_1fr] gap-2 sm:gap-5 py-4 border-b border-gray-100 dark:border-white/8 last:border-0"><label className="sm:text-right sm:pt-2 text-sm font-semibold text-gray-700 dark:text-slate-200">{labels[key]}</label><div>{content}<p className="mt-1 text-xs text-gray-500">{helper}</p></div></div>;
    if (toggleFields.has(key)) return cell(<Switch isSelected={Boolean(settings[key])} onValueChange={value => { setSettings(old => ({ ...old, [key]: value })); markDirty(); }} color="primary" aria-label={labels[key]} />);
    if (isStatusList) { const current = Array.isArray(settings[key]) ? settings[key] as string[] : []; return cell(<div className="grid grid-cols-2 gap-2">{(Array.isArray(settings.orderStatusOptions) ? settings.orderStatusOptions : statuses).map((status) => <label key={status} className="flex items-center gap-2 text-sm text-gray-600 dark:text-slate-300"><input type="checkbox" checked={current.includes(status)} onChange={event => { setSettings(old => ({ ...old, [key]: event.target.checked ? [...(Array.isArray(old[key]) ? old[key] as string[] : []), status] : (Array.isArray(old[key]) ? old[key] as string[] : []).filter(item => item !== status) })); markDirty(); }} />{statusLabels[status] ?? status.replaceAll("_", " ")}</label>)}</div>); }
    const value = typeof settings[key] === "string" ? settings[key] as string : "";
    const onChange = (next: string) => setSettings(old => ({ ...old, [key]: next }));
    if (secretFields.has(key)) return cell(<div className="flex flex-wrap gap-2"><Input className="min-w-0 flex-1" value={revealed[key] ? value : ""} onValueChange={next => { onChange(next); markDirty(); }} placeholder="Saved secret is hidden; enter a replacement or reveal it" type={revealed[key] ? "text" : "password"} /><Button type="button" variant="bordered" onPress={async () => { if (revealed[key]) { setRevealed(old => ({ ...old, [key]: false })); return; } try { const r = await fetch(`/api/admin/settings/tracking/reveal/${key}`, { cache: "no-store" }); const d = await r.json(); if (!r.ok) throw new Error(d.error); setSettings(old => ({ ...old, [key]: d.value })); setRevealed(old => ({ ...old, [key]: true })); } catch (e) { toast.error(e instanceof Error ? e.message : "Could not reveal secret"); } }}>{revealed[key] ? "Hide" : "Reveal saved"}</Button></div>);
    if (textFields.has(key)) return cell(<Textarea minRows={key.includes("Script") ? 4 : 2} value={value} onValueChange={next => { onChange(next); markDirty(); }} placeholder="Paste script or value" />);
    return cell(<Input type={key.toLowerCase().includes("url") ? "url" : "text"} value={value} onValueChange={next => { onChange(next); markDirty(); }} />);
  }

  return <section className="max-w-5xl rounded-2xl border border-gray-100 bg-white p-4 dark:border-white/6 dark:bg-white/4 sm:p-6">
    <h2 className="mb-4 font-display text-lg font-bold text-gray-900 dark:text-white">Tracking Pixels & Integrations</h2>
    <div className="grid grid-cols-2 gap-2 border-b border-gray-100 pb-3 dark:border-white/8 sm:flex sm:flex-wrap">{groups.map(item => <button key={item.tab} type="button" onClick={() => switchTab(item.tab)} className={`min-h-11 rounded-xl px-3 py-2 text-xs font-semibold sm:text-sm ${tab === item.tab ? "bg-primary text-white" : "bg-gray-100 text-gray-600 dark:bg-white/5 dark:text-slate-300"}`}>{item.tab}</button>)}</div>
    <div className="grid grid-cols-1 gap-2 py-4 sm:flex sm:flex-wrap">{activeTab.sections.map(item => <button key={item.name} type="button" onClick={() => { if (discardIfConfirmed()) setSection(item.name); }} className={`flex min-h-11 items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold sm:justify-start ${section === item.name ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300" : "text-gray-500 hover:bg-gray-50 dark:hover:bg-white/5"}`}>{item.name}<span className="rounded-full bg-gray-200/70 px-1.5 py-0.5 text-[10px] dark:bg-white/10">{item.fields.length}</span></button>)}</div>
    {tab === "Google (GTM / GA)" && settings.gtmEnabled && settings.metaEnabled ? <p className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">Disable the Google Tag Manager pixel before using the Facebook Meta pixel and Conversion API.</p> : null}
    {loading ? <p className="py-8 text-center text-sm text-gray-500">Loading tracking settings…</p> : <>
      <div>{activeSection.fields.map(renderField)}</div>
      {fieldError && <p role="alert" className="mt-3 rounded-lg border border-rose-300 bg-rose-50 p-3 text-sm text-rose-800">{fieldError}</p>}
      {keyForHelp(activeSection.fields) ? <p className="mt-2 text-xs text-gray-500">{keyForHelp(activeSection.fields)}</p> : null}
      {tab === "Facebook / Meta" && section === "Google Search Console" ? <p className="mt-2 text-xs text-gray-500">Sitemap URL to submit in Search Console: {typeof window !== "undefined" ? window.location.origin : "https://your-store.com"}/sitemap.xml</p> : null}
      {section === "Facebook Conversion API Settings" ? <Button className="mt-4" variant="bordered" onPress={() => sendTestEvent("meta")}>Send Meta Test Event</Button> : null}
      {section === "TikTok Pixel and Events API" ? <Button className="mt-4" variant="bordered" onPress={() => sendTestEvent("tiktok")}>Send TikTok Test Event</Button> : null}
      {section === "Google Analytics Configurations" ? <Button className="mt-4" variant="bordered" onPress={() => sendTestEvent("ga4")}>Send GA4 Test Event</Button> : null}
      <Button className="mt-5 min-h-11 w-full bg-primary font-semibold text-white sm:w-auto" isLoading={saving} onPress={save}>{saving ? "Saving…" : "Save"}</Button>
    </>}
  </section>;
}

function keyForHelp(fields: string[]) {
  if (fields.includes("metaAccessToken")) return "Secrets are encrypted before storage. Set a stable SETTINGS_ENC_KEY in the server environment. Blank or masked secret fields keep the existing value.";
  if (fields.includes("gaApiSecret")) return "GA4 Admin → Data streams → Measurement Protocol API secrets.";
  if (fields.includes("tiktokAccessToken")) return "TikTok Events Manager → Web Events → Settings → Events API access token.";
  if (fields.includes("gtmHeaderScript")) return "Paste the GTM container bootstrap script. The script is emitted only when Status is enabled.";
  return "";
}
