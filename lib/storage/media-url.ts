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
