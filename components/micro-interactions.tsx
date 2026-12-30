"use client";

import { useEffect } from "react";

/**
 * Site-wide micro-interactions (delegated, no per-component wiring):
 * - Magnetic Button: [data-magnetic] leans toward the cursor.
 * - Velocity Tilt: [data-tilt] tilts with pointer velocity.
 * - Search Expand: search forms grow while focused.
 * CSS in globals.css covers Skeleton Handoff, Tab Pill Glide, Toggle Squash,
 * Origin-Aware Menu, Button to Progress and Liquid Heart.
 */
export function MicroInteractions() {
  useEffect(() => {
    if (typeof window === "undefined") return;
    const finePointer = window.matchMedia("(pointer: fine)").matches;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) return;

    let lastX = 0;
    let lastTime = 0;
    let tiltEl: HTMLElement | null = null;

    function onPointerMove(event: PointerEvent) {
      const target = event.target as HTMLElement | null;
      if (!target) return;

      if (finePointer) {
        const magnetic = target.closest<HTMLElement>("[data-magnetic]");
        if (magnetic) {
          const rect = magnetic.getBoundingClientRect();
          const x = ((event.clientX - rect.left) / rect.width - 0.5) * 8;
          const y = ((event.clientY - rect.top) / rect.height - 0.5) * 6;
          magnetic.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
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
      const form = (event.target as HTMLElement | null)?.closest<HTMLElement>(".search, .store-global-search");
      form?.classList.add("search-expanded");
    }
    function onFocusOut(event: FocusEvent) {
      const form = (event.target as HTMLElement | null)?.closest<HTMLElement>(".search, .store-global-search");
      if (form && !form.contains(event.relatedTarget as Node)) form.classList.remove("search-expanded");
    }

    document.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("pointerout", onPointerOut, { passive: true });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      document.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("pointerout", onPointerOut);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, []);

  return null;
}
