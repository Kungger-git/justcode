import type { MetadataRoute } from "next";
import { getAllPages } from "@/lib/wiki";
import { site } from "@/lib/site";

export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  const staticRoutes = [
    "",
    "wiki/",
    "cheatsheet/",
    "architecture/",
    "providers/",
    "faq/",
  ].map((path) => ({
    url: `${site.url}/${path}`.replace(/\/+$/, "/"),
    lastModified: now,
    changeFrequency: "weekly" as const,
    priority: path === "" ? 1 : 0.8,
  }));

  const wikiRoutes = getAllPages().map((page) => ({
    url: `${site.url}/wiki/${page.slug}/`,
    lastModified: now,
    changeFrequency: "monthly" as const,
    priority: 0.6,
  }));

  return [...staticRoutes, ...wikiRoutes];
}
