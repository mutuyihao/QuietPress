import { getSiteSettings } from "@/lib/queries";
import { connection } from "next/server";
import { getInstallationConfig } from "@/lib/install/config";
import { getDefaultSiteUrl, normalizeSiteUrl } from "@/lib/env";
import type { MetadataRoute } from "next";

export const revalidate = 86400;

export default async function robots(): Promise<MetadataRoute.Robots> {
  if (!getInstallationConfig()) await connection();
  const settings = await getSiteSettings();
  const baseUrl = normalizeSiteUrl(settings?.base_url || getDefaultSiteUrl());

  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: ["/admin/", "/auth/", "/api/", "/install"],
    },
    sitemap: `${baseUrl}/sitemap.xml`,
  };
}
