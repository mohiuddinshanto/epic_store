import type { MetadataRoute } from "next";

const origin = (process.env.FRONTEND_URL ?? "https://woocommerce.epicoptimize.com").split(",")[0].replace(/\/$/, "");

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/onboarding", "/account", "/checkout", "/api/"] }],
    sitemap: `${origin}/sitemap.xml`,
  };
}
