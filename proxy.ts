import { updateSession } from "@/lib/supabase/proxy";
import { getInstallationConfig, isReadOnlyPreview } from "@/lib/install/config";
import { NextResponse, type NextRequest } from "next/server";

const isDev = process.env.NODE_ENV !== "production";

function getOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:"
      ? url.origin
      : null;
  } catch {
    return null;
  }
}

const configuredImageOrigins = Array.from(
  new Set(
    [
      getOrigin(process.env.NEXT_PUBLIC_SUPABASE_URL),
      getOrigin(process.env.S3_PUBLIC_URL_BASE),
    ].filter(Boolean),
  ),
);

const analyticsScriptSources = [
  "https://va.vercel-scripts.com",
  "https://static.cloudflareinsights.com",
];

const analyticsConnectSources = [
  "https://vitals.vercel-insights.com",
  "https://cloudflareinsights.com",
];

function serializeCsp(directives: string[]): string {
  return directives
    .filter(Boolean)
    .join("; ")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function buildProtectedRouteCsp(nonce: string): string {
  return serializeCsp([
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    `img-src 'self' data: blob: https://*.supabase.co https://*.supabase.in ${configuredImageOrigins.join(" ")}`,
    "font-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""} ${analyticsScriptSources.join(" ")}`,
    `connect-src 'self' https://*.supabase.co https://*.supabase.in ${analyticsConnectSources.join(" ")}${isDev ? " http://localhost:* ws://localhost:* http://127.0.0.1:* ws://127.0.0.1:*" : ""}`,
    "form-action 'self'",
    isDev ? "" : "upgrade-insecure-requests",
  ]);
}

export function isProtectedPageRoute(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/auth" ||
    pathname.startsWith("/auth/")
  );
}

export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;
  const installation = getInstallationConfig();
  if (isReadOnlyPreview(installation)) {
    const isRead = request.method === "GET" || request.method === "HEAD";
    const publicApis = ["/api/health", "/api/search", "/api/comments"];
    const privateRoute =
      /^\/(?:admin|auth|oauth|install|\.well-known)(?:\/|$)/.test(path) ||
      (path.startsWith("/api/") && !publicApis.includes(path));
    if (isRead && !privateRoute) return NextResponse.next();
    return NextResponse.json(
      {
        ok: false,
        error: { code: "READ_ONLY_PREVIEW", message: "此预览仅提供公开内容。" },
      },
      { status: 403, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (!installation) {
    if (
      path === "/install" ||
      path === "/api/install" ||
      path === "/api/health"
    )
      return NextResponse.next();
    if (
      path.startsWith("/api/") ||
      path.startsWith("/oauth/") ||
      path.startsWith("/.well-known/") ||
      (request.method !== "GET" && request.method !== "HEAD")
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: { code: "SETUP_REQUIRED", message: "站点等待初始化。" },
        },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      );
    }
    const redirect = NextResponse.redirect(
      new URL("/install", request.url),
      307,
    );
    redirect.headers.set("Cache-Control", "no-store");
    return redirect;
  }
  if (path === "/install")
    return NextResponse.redirect(new URL("/auth/login", request.url));
  if (!isProtectedPageRoute(path)) {
    return await updateSession(request);
  }

  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const cspHeader = buildProtectedRouteCsp(nonce);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", cspHeader);

  const response = await updateSession(request, requestHeaders);
  response.headers.set("Content-Security-Policy", cspHeader);

  return response;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
