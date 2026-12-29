"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { FormEvent, useEffect, useState } from "react";
import { FiGrid, FiSearch, FiShoppingBag, FiUser, FiX } from "react-icons/fi";
import { getStoreStatus } from "../lib/store-status";
import { ThemeToggleButton } from "./store-theme";

export function SiteHeader() {
  const pathname = usePathname();
  const router = useRouter();
  const [storeName, setStoreName] = useState("");
  const [logoUrl, setLogoUrl] = useState("");
  const [count, setCount] = useState(0);
  const [query, setQuery] = useState("");
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  useEffect(() => {
    getStoreStatus()
      .then((data) => {
        setStoreName(data.config?.storeName ?? "");
        setLogoUrl(data.config?.logoUrl ?? "");
      })
      .catch(() => setStoreName(""));
    const syncCart = () => {
      try {
        const items = JSON.parse(localStorage.getItem("epic-cart") ?? "[]") as Array<{ qty?: number }>;
        setCount(items.reduce((sum, item) => sum + (Number(item.qty) || 1), 0));
      } catch {
        setCount(0);
      }
    };
    syncCart();
    window.addEventListener("epic-cart-updated", syncCart);
    window.addEventListener("storage", syncCart);
    window.addEventListener("pageshow", syncCart);
    return () => {
      window.removeEventListener("epic-cart-updated", syncCart);
      window.removeEventListener("storage", syncCart);
      window.removeEventListener("pageshow", syncCart);
    };
  }, []);

  useEffect(() => setMobileSearchOpen(false), [pathname]);

  if (pathname === "/" || pathname?.startsWith("/admin") || pathname?.startsWith("/onboarding")) return null;

  function submitSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const term = query.trim();
    router.push(term ? `/shop?q=${encodeURIComponent(term)}` : "/shop");
    setMobileSearchOpen(false);
  }

  return (
    <header className="store-global-header">
      <div className="store-global-header-main">
        <Link href="/" className="store-global-brand" aria-label={`${storeName || "Store"} home`}>
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt="" className="store-global-logo" />
          ) : (
            <span className="store-global-logo-fallback">{(storeName || "E").charAt(0).toUpperCase()}</span>
          )}
          <span className="store-global-brand-name">{storeName || "Store"}</span>
        </Link>

        <nav className="store-global-links" aria-label="Main navigation">
          <Link href="/" prefetch>হোম</Link>
          <Link href="/shop" prefetch><FiGrid size={15} /> শপ</Link>
        </nav>

        <form className="store-global-search desktop" role="search" onSubmit={submitSearch}>
          <FiSearch aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="পণ্য খুঁজুন..." aria-label="পণ্য খুঁজুন" />
          <button type="submit">খুঁজুন</button>
        </form>

        <div className="store-global-actions">
          <button
            type="button"
            className="store-global-icon mobile-search-toggle"
            aria-label={mobileSearchOpen ? "সার্চ বন্ধ করুন" : "সার্চ করুন"}
            onClick={() => setMobileSearchOpen((open) => !open)}
          >
            {mobileSearchOpen ? <FiX /> : <FiSearch />}
          </button>
          <ThemeToggleButton className="store-global-icon" />
          <Link href="/account" className="store-global-icon" aria-label="অ্যাকাউন্ট" prefetch><FiUser /></Link>
          <Link href="/checkout" className="store-global-cart" aria-label={`কার্ট, ${count}টি পণ্য`} prefetch>
            <FiShoppingBag />
            <span className="store-global-cart-label">কার্ট</span>
            <span className="store-global-cart-count">{count}</span>
          </Link>
        </div>
      </div>
      {mobileSearchOpen && (
        <form className="store-global-search mobile" role="search" onSubmit={submitSearch}>
          <FiSearch aria-hidden="true" />
          <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder="পণ্যের নাম লিখে খুঁজুন..." aria-label="পণ্য খুঁজুন" />
          <button type="submit">খুঁজুন</button>
        </form>
      )}
    </header>
  );
}
