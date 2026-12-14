"use client";

import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { FiMessageCircle, FiMessageSquare, FiPhone, FiX } from "react-icons/fi";
import { getStoreStatus } from "../lib/store-status";
import { waNumber } from "../lib/wa";

type ChatConfig = {
  enabled?: boolean;
  whatsapp?: { enabled?: boolean; number?: string; template?: string };
  messenger?: { enabled?: boolean; url?: string };
  phone?: string;
};

function whatsappUrl(number: string, template?: string) {
  const normalized = waNumber(number);
  if (!normalized) return "";
  return `https://wa.me/${normalized}?text=${encodeURIComponent(template || "Hello, I have an inquiry about your store.")}`;
}

export function StoreChatWidget() {
  const pathname = usePathname();
  const [config, setConfig] = useState<ChatConfig | null>(null);
  const [bottomNav, setBottomNav] = useState(true);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    getStoreStatus().then((status) => {
      if (!active) return;
      setConfig(status.config?.chatConfig ?? null);
      setBottomNav(status.config?.featureFlags?.bottomNav !== false);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => setOpen(false), [pathname]);

  if (
    pathname === "/" || pathname?.startsWith("/admin") || pathname?.startsWith("/onboarding") ||
    config?.enabled === false
  ) return null;

  const wa = config?.whatsapp?.enabled && config.whatsapp.number
    ? whatsappUrl(config.whatsapp.number, config.whatsapp.template)
    : "";
  const messenger = config?.messenger?.enabled === false ? "" : config?.messenger?.url ?? "";
  const phone = config?.phone ?? "";
  if (!wa && !messenger && !phone) return null;

  return (
    <div className={`store-chat-widget ${bottomNav ? "store-chat-widget--above-nav" : "store-chat-widget--bottom"}`}>
      {open && (
        <section className="store-chat-panel" aria-label="Customer support options">
          <div className="store-chat-panel-heading">
            <strong>Need help? Chat with us</strong>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close support options"><FiX /></button>
          </div>
          {wa && <a className="store-chat-option store-chat-option--whatsapp" href={wa} target="_blank" rel="noreferrer"><FiMessageCircle /> Chat on WhatsApp</a>}
          {messenger && <a className="store-chat-option store-chat-option--messenger" href={messenger} target="_blank" rel="noreferrer"><FiMessageSquare /> Facebook Messenger</a>}
          {phone && <a className="store-chat-option store-chat-option--phone" href={`tel:${phone}`}><FiPhone /> Call {phone}</a>}
        </section>
      )}
      <button
        type="button"
        className="store-chat-toggle"
        onClick={() => setOpen((value) => !value)}
        aria-label={open ? "Close customer support" : "Open customer support"}
        aria-expanded={open}
      >
        {open ? <FiX /> : <FiMessageCircle />}
      </button>
    </div>
  );
}
