import type { MetadataRoute } from "next";
import { SITE_URL } from "../lib/site-url";
import { fetchPublicBlogSlugs } from "../lib/public-blog";

const PUBLIC_ROUTES = ["", "/about", "/academics", "/admissions", "/careers", "/blog"];

// Blog posts come from the API (tagged fetch, refreshed on publish/archive).
// If the API is down the static routes are still listed.
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const posts = await fetchPublicBlogSlugs();
  return [
    ...PUBLIC_ROUTES.map((route) => ({ url: `${SITE_URL}${route}`, lastModified: new Date() })),
    ...posts.map((p) => ({ url: `${SITE_URL}/blog/${p.slug}`, lastModified: new Date(p.updatedAt) })),
  ];
}
