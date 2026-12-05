import { connection } from "next/server";
import { getInstallationConfig } from "@/lib/install/config";
import { getSitemapEntries, getAllTags, getSiteSettings } from "@/lib/queries";
import { getDefaultSiteUrl, normalizeSiteUrl } from "@/lib/env";
import { postPath, tagPath } from "@/lib/route-segments";
import type { MetadataRoute } from "next";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (!getInstallationConfig()) await connection();
  const [posts, tags, settings] = await Promise.all([
    getSitemapEntries(),
    getAllTags(),
    getSiteSettings(),
  ]);

  const baseUrl = normalizeSiteUrl(settings?.base_url || getDefaultSiteUrl());

  const staticPages: MetadataRoute.Sitemap = [
    {
      url: baseUrl,
      lastModified: new Date(),
      changeFrequency: "daily",
      priority: 1,
    },
    {
      url: `${baseUrl}/about`,
      lastModified: new Date(),
      changeFrequency: "monthly",
      priority: 0.8,
    },
    {
      url: `${baseUrl}/tags`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/archive`,
      lastModified: new Date(),
      changeFrequency: "weekly",
      priority: 0.7,
    },
  ];

  const postPages: MetadataRoute.Sitemap = posts.map((post) => ({
    url: `${baseUrl}${postPath(post.slug)}`,
    lastModified: new Date(post.updated_at),
    changeFrequency: "weekly" as const,
    priority: 0.9,
  }));

  const tagPages: MetadataRoute.Sitemap = tags.map((tag) => ({
    url: `${baseUrl}${tagPath(tag.slug)}`,
    lastModified: new Date(),
    changeFrequency: "weekly" as const,
    priority: 0.6,
  }));

  return [...staticPages, ...postPages, ...tagPages];
}
