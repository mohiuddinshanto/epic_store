"use client";

import { useEffect } from "react";

/**
 * Site-wide premium micro-interactions, delegated and auto-detected so
 * every page (storefront, checkout, admin) gets them with no wiring:
 *  1 Search Expand · 2 Skeleton Handoff · 3 Tab Pill Glide (CSS)
 *  4 Toggle Squash (CSS) · 5 Origin-Aware Menu (CSS) · 6 Magnetic Button
 *  7 Button to Progress · 8 Velocity Tilt · 9 Hold to Confirm
 * 10 Liquid Heart · plus reveal-on-scroll. Reduced-motion safe;
 * hover effects only on fine pointers.
 */

const CTA_TEXT = /(order|checkout|buy|add to cart|place order|pay|submit|save|confirm|অর্ডার|কিনুন|চেকআউট|সেভ|নিশ্চিত)/i;
const DANGER_TEXT = /^(delete|remove|block|discard|মুছুন|ডিলিট|ব্লক)/i;
const HEART_LABEL = /(wishlist|favourite|favorite|heart|পছন্দ)/i;

function isPrimaryCta(el: HTMLElement): boolean {
  if (el.dataset.magnetic !== undefined) return true;
  const cls = typeof el.className === "string" ? el.className : "";
  if (/bg-(indigo|emerald|rose|violet|fuchsia|sky|teal|amber|orange|red|green|blue|primary|black|slate-9|gray-9)/.test(cls)) return true;
  if (el.getAttribute("data-color") === "primary") return true;
  if ((el as HTMLButtonElement).type === "submit") return true;
  const text = (el.textContent || "").trim();
  return text.length > 0 && text.length < 40 && CTA_TEXT.test(text);
}

function enhance(root: ParentNode) {
  root.querySelectorAll<HTMLElement>("button, a[href]").forEach((el) => {
    if (el.dataset.epicEnhanced) return;
    el.dataset.epicEnhanced = "1";
    el.classList.add("btn-progress");
    if (isPrimaryCta(el)) el.dataset.magnetic = "";
    const text = (el.textContent || "").trim();
    if (el.tagName === "BUTTON" && DANGER_TEXT.test(text) && (el as HTMLButtonElement).type !== "submit") {
      el.dataset.holdConfirm = "";
      el.classList.add("hold-confirm");
      if (!el.title) el.title = "Press and hold to confirm";
    }
    const label = el.getAttribute("aria-label") || "";
    if (HEART_LABEL.test(label) || el.querySelector("svg.lucide-heart")) el.classList.add("liquid-heart");
  });

  root
    .querySelectorAll<HTMLElement>("article, a[href^='/product/'], a[href^='/category/'], [class*='product-card'], [class*='category-card']")
    .forEach((el) => {
      if (el.dataset.tilt === undefined && el.querySelector("img")) el.dataset.tilt = "";
    });

  root.querySelectorAll<HTMLElement>(".animate-pulse").forEach((el) => el.classList.add("skeleton-shimmer"));

  root
    .querySelectorAll<HTMLInputElement>("input[type='search'], input[placeholder*='earch'], input[placeholder*='খুঁজ']")
    .forEach((input) => input.closest<HTMLElement>("form, label, div")?.classList.add("epic-search"));
}

export function MicroInteractions() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const finePointer = window.matchMedia("(pointer: fine)").matches;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    enhance(document);
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        m.addedNodes.forEach((node) => {
          if (node instanceof HTMLElement) enhance(document);
        });
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    if (reduced) return () => observer.disconnect();

    const reveal = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            entry.target.classList.add("epic-revealed");
            reveal.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.08, rootMargin: "0px 0px -4% 0px" },
    );
    const watchReveals = () =>
      document.querySelectorAll<HTMLElement>("main section, main article, .epic-reveal").forEach((el) => {
        if (!el.classList.contains("epic-reveal-watch")) {
          el.classList.add("epic-reveal-watch");
          reveal.observe(el);
        }
      });
    watchReveals();
    const revealTimer = window.setInterval(watchReveals, 1500);

    let lastX = 0;
    let lastTime = 0;
    let tiltEl: HTMLElement | null = null;
    let magneticEl: HTMLElement | null = null;

    function onPointerMove(event: PointerEvent) {
      if (!finePointer) return;
      const target = event.target as HTMLElement | null;
      if (!target) return;
      const magnetic = target.closest<HTMLElement>("[data-magnetic]");
      if (magneticEl && magneticEl !== magnetic) {
        magneticEl.style.transform = "";
        magneticEl = null;
      }
      if (magnetic) {
        const rect = magnetic.getBoundingClientRect();
        const x = ((event.clientX - rect.left) / rect.width - 0.5) * 8;
        const y = ((event.clientY - rect.top) / rect.height - 0.5) * 6;
        magnetic.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
        magneticEl = magnetic;
      }
      const tilt = target.closest<HTMLElement>("[data-tilt]");
      if (tiltEl && tiltEl !== tilt) {
        tiltEl.style.transform = "";
        tiltEl = null;
      }
      if (tilt) {
        const now = performance.now();
        const velocity = lastTime ? (event.clientX - lastX) / Math.max(1, now - lastTime) : 0;
        lastX = event.clientX;
        lastTime = now;
        const rect = tilt.getBoundingClientRect();
        const px = (event.clientX - rect.left) / rect.width - 0.5;
        const py = (event.clientY - rect.top) / rect.height - 0.5;
        const rotateY = Math.max(-7, Math.min(7, px * 6 + velocity * 4));
        const rotateX = Math.max(-5, Math.min(5, -py * 5));
        tilt.style.transform = `perspective(900px) rotateX(${rotateX.toFixed(2)}deg) rotateY(${rotateY.toFixed(2)}deg) translateY(-4px)`;
        tiltEl = tilt;
      }
    }

    function onPointerOut(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      const magnetic = target?.closest<HTMLElement>("[data-magnetic]");
      if (magnetic && !magnetic.contains(event.relatedTarget as Node)) magnetic.style.transform = "";
      const tilt = target?.closest<HTMLElement>("[data-tilt]");
      if (tilt && !tilt.contains(event.relatedTarget as Node)) {
        tilt.style.transform = "";
        if (tiltEl === tilt) tiltEl = null;
      }
    }

    function onFocusIn(event: FocusEvent) {
      (event.target as HTMLElement | null)
        ?.closest<HTMLElement>(".search, .store-global-search, .epic-search")
        ?.classList.add("search-expanded");
    }
    function onFocusOut(event: FocusEvent) {
      const wrap = (event.target as HTMLElement | null)?.closest<HTMLElement>(".search, .store-global-search, .epic-search");
      if (wrap && !wrap.contains(event.relatedTarget as Node)) wrap.classList.remove("search-expanded");
    }

    function onClick(event: MouseEvent) {
      const heart = (event.target as HTMLElement | null)?.closest<HTMLElement>(".liquid-heart");
      if (heart) {
        const on = heart.dataset.active !== "true";
        heart.dataset.active = on ? "true" : "false";
        heart.classList.remove("liquid-heart-pop");
        void heart.offsetWidth;
        if (on) heart.classList.add("liquid-heart-pop");
      }
    }

    let holdTimer: number | undefined;
    let holdEl: HTMLElement | null = null;
    let holdFired = false;
    function onPointerDown(event: PointerEvent) {
      const el = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-hold-confirm]");
      if (!el) return;
      holdEl = el;
      holdFired = false;
      el.classList.add("hold-confirming");
      holdTimer = window.setTimeout(() => {
        holdFired = true;
        el.classList.remove("hold-confirming");
        el.dataset.holdDone = "1";
        el.click();
        delete el.dataset.holdDone;
      }, 900);
    }
    function onPointerUp() {
      if (holdEl && !holdFired) {
        window.clearTimeout(holdTimer);
        holdEl.classList.remove("hold-confirming");
        holdEl = null;
      }
    }
    function onClickCapture(event: MouseEvent) {
      const el = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-hold-confirm]");
      if (el && !el.dataset.holdDone) {
        event.preventDefault();
        event.stopPropagation();
      }
    }

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerout", onPointerOut, { passive: true });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("click", onClick);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerUp);
    document.addEventListener("click", onClickCapture, true);
    return () => {
      observer.disconnect();
      reveal.disconnect();
      window.clearInterval(revealTimer);
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("click", onClick);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerUp);
      document.removeEventListener("click", onClickCapture, true);
    };
  }, []);

  return null;
}
