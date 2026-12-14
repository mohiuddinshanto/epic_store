"use client";

export type MetaEvent = { name: string; id: string; data?: Record<string, unknown>; serverUserData?: { email?: string; phone?: string } };

export function trackMeta(name: string, data: Record<string, unknown> = {}, id?: string) {
  if (typeof window === "undefined") return;
  const w = window as typeof window & { fbq?: (...args: unknown[]) => void };
  if (w.fbq) w.fbq("track", name, data, id ? { eventID: id } : undefined);
  else if (typeof window !== "undefined") window.setTimeout(() => { if (w.fbq) w.fbq("track", name, data, id ? { eventID: id } : undefined); }, 700);
}

export function emitMeta(name: string, data: Record<string, unknown> = {}, eventId?: string, serverUserData?: { email?: string; phone?: string }) {
  const id = eventId ?? crypto.randomUUID();
  if (typeof window !== "undefined") queueMicrotask(() => window.dispatchEvent(new CustomEvent<MetaEvent>("store:meta-event", { detail: { name, data, id, serverUserData } })));
  return id;
}

export function readMetaCookies() {
  const get = (key: string) => {
    const value = document.cookie.split("; ").find((cookie) => cookie.startsWith(`${key}=`))?.slice(key.length + 1) ?? "";
    try { return decodeURIComponent(value); } catch { return value; }
  };
  return { fbp: get("_fbp"), fbc: get("_fbc"), ttclid: get("ttclid"), ttp: get("_ttp") };
}
