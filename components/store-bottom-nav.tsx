"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { FiGrid, FiHome, FiShoppingBag, FiUser } from "react-icons/fi";
import { getStoreStatus } from "../lib/store-status";

function readCartCount(): number {
  try {
    const items = JSON.parse(localStorage.getItem("epic-cart") ?? "[]") as Array<{ qty?: number }>;
    return items.reduce((sum, item) => sum + (Number(item.qty) || 1), 0);
  } catch {
    return 0;
  }
}

export function StoreBottomNav() {
  const pathname = usePathname();
  const [enabled, setEnabled] = useState(false);
  const [ready, setReady] = useState(false);
  const [count, setCount] = useState(0);

  useEffect(() => {
    let alive = true;
    getStoreStatus()
      .then((s) => {
        if (alive) {
          setEnabled(s?.config?.featureFlags?.bottomNav !== false);
          setReady(true);
        }
      })
      .catch(() => {
        if (alive) {
          setEnabled(true);
          setReady(true);
        }
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const update = () => {
      setCount(readCartCount());
    };
    update();
    window.addEventListener("storage", update);
    window.addEventListener("epic-cart-updated", update);
    window.addEventListener("pageshow", update);
    return () => {
      window.removeEventListener("storage", update);
      window.removeEventListener("epic-cart-updated", update);
      window.removeEventListener("pageshow", update);
    };
  }, []);

  const hiddenRoute = pathname?.startsWith("/admin") || pathname?.startsWith("/onboarding");
  const showBar = ready && !hiddenRoute && enabled;

  useEffect(() => {
    const cls = "has-store-bottom-nav";
    if (showBar) document.body.classList.add(cls);
    else document.body.classList.remove(cls);
    return () => document.body.classList.remove(cls);
  }, [showBar]);

  if (!showBar) return null;

  return (
    <>
      <nav
        className="store-bottom-nav fixed bottom-0 inset-x-0 z-40 border-t border-slate-200 bg-white/95 backdrop-blur-lg px-1 pt-1.5 shadow-[0_-8px_30px_rgba(15,23,42,0.08)] md:hidden"
        style={{ paddingBottom: "calc(4px + env(safe-area-inset-bottom, 0px))" }}
        aria-label="Quick navigation"
      >
        <div className="grid grid-cols-4">
          <Link
            href="/"
            prefetch
            className={`flex flex-col items-center gap-0.5 rounded-xl py-1 text-[10px] font-semibold ${pathname === "/" ? "text-[var(--primary)]" : "text-slate-500"}`}
          >
            <FiHome className="text-base" /> হোম
          </Link>
          <Link
            href="/shop"
            prefetch
            className={`flex flex-col items-center gap-0.5 rounded-xl py-1 text-[10px] font-semibold ${pathname === "/shop" ? "text-[var(--primary)]" : "text-slate-500"}`}
          >
            <FiGrid className="text-base" /> শপ
          </Link>
          <Link href="/checkout" prefetch className="relative flex flex-col items-center gap-0.5 rounded-xl py-1 text-[10px] font-semibold text-slate-500">
            <span className="relative">
              <FiShoppingBag className="text-base" />
              {count > 0 && (
                <span className="absolute -right-2 -top-1.5 grid h-4 w-4 place-items-center rounded-full bg-[var(--primary)] text-[9px] font-bold text-white">
                  {count}
                </span>
              )}
            </span>
            ব্যাগ
          </Link>
          <Link href="/account" prefetch className="flex flex-col items-center gap-0.5 rounded-xl py-1 text-[10px] font-semibold text-slate-500">
            <FiUser className="text-base" /> প্রোফাইল
          </Link>
        </div>
      </nav>
    </>
  );
}
