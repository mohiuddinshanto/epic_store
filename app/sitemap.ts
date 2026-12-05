import type { MetadataRoute } from "next";
import { internalApiUrl } from "../lib/internal-api";
import { productUrl } from "../lib/product-url";

const origin = (process.env.FRONTEND_URL ?? process.env.NEXT_PUBLIC_SITE_URL ?? "https://localhost").split(",")[0].replace(/\/$/, "");

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const now = new Date();
  const entries: MetadataRoute.Sitemap = ["", "/shop"].map(path => ({ url: `${origin}${path}`, lastModified: now, changeFrequency: "daily", priority: path ? 0.8 : 1 }));
  try {
    const [categoryResponse, productResponse] = await Promise.all([
      fetch(internalApiUrl("/api/categories"), { cache: "no-store", signal: AbortSignal.timeout(3000) }),
      fetch(internalApiUrl("/api/products"), { cache: "no-store", signal: AbortSignal.timeout(3000) }),
    ]);
    if (categoryResponse.ok) {
      const categories = await categoryResponse.json() as Array<{ slug?: string; updatedAt?: string }>;
      entries.push(...categories.filter(item => item.slug).map(item => ({ url: `${origin}/categories/${encodeURIComponent(item.slug!)}`, lastModified: item.updatedAt ? new Date(item.updatedAt) : now, changeFrequency: "weekly" as const, priority: 0.6 })));
    }
    if (productResponse.ok) {
      const products = await productResponse.json() as Array<{ slug?: string; name?: string; id?: string; updatedAt?: string }>;
      entries.push(...products.filter(item => item.slug).map(item => ({ url: `${origin}${productUrl(item.slug!, item.name, item.id)}`, lastModified: item.updatedAt ? new Date(item.updatedAt) : now, changeFrequency: "weekly" as const, priority: 0.7 })));
    }
  } catch { /* Keep the static sitemap entries when the API is offline. */ }
  return entries;
}
