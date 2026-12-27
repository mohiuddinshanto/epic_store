import type { MetadataRoute } from "next";
import { fetchInternalJson } from "../lib/internal-fetch";
import { productUrl } from "../lib/product-url";

const origin = (process.env.FRONTEND_URL ?? process.env.NEXT_PUBLIC_SITE_URL ?? "https://woocommerce.epicoptimize.com").split(",")[0].replace(/\/$/, "");

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = ["", "/shop"].map(path => ({ url: `${origin}${path}`, lastModified: now, changeFrequency: "daily" as const, priority: path ? 0.8 : 1 }));
  const categories = await fetchInternalJson<Array<{ slug?: string; updatedAt?: string }>>("/api/categories");
  if (categories) entries.push(...categories.filter(i => i.slug).map(i => ({ url: `${origin}/categories/${encodeURIComponent(i.slug!)}`, lastModified: i.updatedAt ? new Date(i.updatedAt) : now, changeFrequency: "weekly" as const, priority: 0.6 })));
  const products = await fetchInternalJson<Array<{ slug?: string; name?: string; id?: string; updatedAt?: string }>>("/api/products");
  if (products) entries.push(...products.filter(i => i.slug).map(i => ({ url: `${origin}${productUrl(i.slug!, i.name, i.id)}`, lastModified: i.updatedAt ? new Date(i.updatedAt) : now, changeFrequency: "weekly" as const, priority: 0.7 })));
  return entries;
}
