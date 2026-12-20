"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { captureOrderSourceTouch } from "../api/order-source";

export function OrderSourceTracker() {
  const pathname = usePathname();
  useEffect(() => {
    if (!pathname || pathname.startsWith("/admin")) return;
    captureOrderSourceTouch(window.location.href, document.referrer, navigator.userAgent);
  }, [pathname]);
  return null;
}
