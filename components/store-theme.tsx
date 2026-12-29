"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { FiMoon, FiSun } from "react-icons/fi";
import { getStoreStatus } from "../lib/store-status";

const CATALOG_VARS: Record<string, string> = {
  "--color-primary": "#093d2b",
  "--color-primary-dark": "#0c4e37",
  "--primary": "#093d2b",
  "--primary-hover": "#0c4e37",
  "--primary-light": "#ecfdf5",
  "--primary-gradient": "linear-gradient(135deg, #093d2b 0%, #12573d 100%)",
};

export function StoreTheme() {
  const pathname = usePathname();
  const original = useRef<Record<string, string> | null>(null);
  const [mode, setMode] = useState<"light" | "dark">("light");

  useEffect(() => {
    if (pathname?.startsWith("/admin") || pathname?.startsWith("/onboarding")) {
      delete document.documentElement.dataset.storeTheme;
      document.documentElement.classList.remove("dark");
      return;
    }
    let preference: "light" | "dark";
    try {
      const saved = localStorage.getItem("epic-store-theme");
      preference = saved === "dark" || saved === "light"
        ? saved
        : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch {
      preference = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    }
    setMode(preference);
    document.documentElement.dataset.storeTheme = preference;
    document.documentElement.classList.toggle("dark", preference === "dark");
  }, [pathname]);

  function toggleMode() {
    const next = mode === "dark" ? "light" : "dark";
    setMode(next);
    document.documentElement.dataset.storeTheme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem("epic-store-theme", next);
    } catch {
      // The current page still changes theme when storage is unavailable.
    }
  }

  useEffect(() => {
    if (pathname?.startsWith("/admin") || pathname?.startsWith("/onboarding")) {
      if (original.current) {
        for (const key of Object.keys(CATALOG_VARS)) {
          document.body.style.setProperty(key, original.current[key] ?? "");
        }
      }
      return;
    }

    let alive = true;
    getStoreStatus()
      .then((s) => {
        if (!alive) return;
        if (!original.current) {
          original.current = {};
          for (const key of Object.keys(CATALOG_VARS)) {
            original.current[key] = document.body.style.getPropertyValue(key);
          }
        }
        const layout = s?.config?.homePageConfig?.layout ?? "classic";
        const target = layout === "catalog" ? CATALOG_VARS : original.current;
        for (const key of Object.keys(CATALOG_VARS)) {
          document.body.style.setProperty(key, target[key] ?? "");
        }
      })
      .catch(() => {
        if (!alive) return;
        if (original.current) {
          for (const key of Object.keys(CATALOG_VARS)) {
            document.body.style.setProperty(key, original.current[key] ?? "");
          }
        }
      });
    return () => {
      alive = false;
    };
  }, [pathname]);

  // Theme switching lives in the header (ThemeToggleButton); this component
  // only applies the saved preference and catalog colours.
  void mode;
  void toggleMode;
  return null;
}

export function ThemeToggleButton({ className = "" }: { className?: string }) {
  const [mode, setMode] = useState<"light" | "dark">("light");

  useEffect(() => {
    const sync = () => setMode(document.documentElement.dataset.storeTheme === "dark" ? "dark" : "light");
    sync();
    window.addEventListener("epic-store-theme-changed", sync);
    return () => window.removeEventListener("epic-store-theme-changed", sync);
  }, []);

  function toggle() {
    const next = document.documentElement.dataset.storeTheme === "dark" ? "light" : "dark";
    document.documentElement.dataset.storeTheme = next;
    document.documentElement.classList.toggle("dark", next === "dark");
    try {
      localStorage.setItem("epic-store-theme", next);
    } catch {
      // The current page still changes theme when storage is unavailable.
    }
    setMode(next);
    window.dispatchEvent(new Event("epic-store-theme-changed"));
  }

  return (
    <button
      type="button"
      className={`theme-toggle-btn ${className}`}
      onClick={toggle}
      aria-label={mode === "dark" ? "লাইট মোড চালু করুন" : "ডার্ক মোড চালু করুন"}
      title={mode === "dark" ? "Light mode" : "Dark mode"}
    >
      {mode === "dark" ? <FiSun aria-hidden="true" /> : <FiMoon aria-hidden="true" />}
    </button>
  );
}
