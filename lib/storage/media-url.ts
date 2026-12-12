// Local files are exported as absolute URLs. Next Image can optimize the same
// files internally without requiring a deployment-time remote host allowlist.
export function coverImageSource(source: string, ...siteUrls: string[]) {
  const image = URL.parse(source);
  if (
    !image ||
    !["http:", "https:"].includes(image.protocol) ||
    !image.pathname.startsWith("/media/")
  ) {
    return source;
  }
  return siteUrls.some((site) => URL.parse(site)?.origin === image.origin)
    ? image.pathname + image.search
    : source;
}

// Next embeds only public origins, matching the image optimizer and the page CSP.
// Local media is rewritten to a relative /media path before optimization.
export const unsupportedCoverMessage =
  "本站暂不支持这个封面地址。请上传图片，或使用已配置的图片来源。";
export function isSupportedCover(
  source: string,
  ...siteUrls: string[]
): boolean {
  if (!source) return true;
  const url = URL.parse(source);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    return false;
  if (coverImageSource(source, ...siteUrls).startsWith("/media/")) return true;
  return (
    (url.protocol === "https:" &&
      !url.port &&
      /\.supabase\.(?:co|in)$/.test(url.hostname)) ||
    (process.env.QUIETPRESS_IMAGE_ORIGINS ?? "").split(",").includes(url.origin)
  );
}
