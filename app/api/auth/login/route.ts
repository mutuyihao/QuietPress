import { getInstallationConfig } from "@/lib/install/config";
import { getApplicationExecutor } from "@/lib/db/application";
import { authenticateSqlOwner, ownerSessionCookie } from "@/lib/auth/owner";
import { createClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { checkRateLimitForRequest } from "@/lib/rate-limit";
import { validateSameOriginRequest } from "@/lib/csrf";
import { withApiRoute } from "@/lib/api-response";
import { logger } from "@/lib/logger";

function browserOrigin(request: NextRequest) {
  // This route validates the browser origin before it can produce a redirect.
  return new URL(
    request.headers.get("origin") ||
      request.headers.get("referer") ||
      request.url,
  ).origin;
}

function loginRedirect(request: NextRequest, error: string) {
  const url = new URL("/auth/login", browserOrigin(request));
  url.searchParams.set("error", error);
  return NextResponse.redirect(url, { status: 303 });
}

function loginInternalError(
  request: NextRequest,
  code: string,
  err: unknown,
  requestId: string,
  message = "登录服务暂时不可用，请稍后再试。",
) {
  logger.error("login internal error", { code, requestId, err });
  return loginRedirect(request, `${message} (ref: ${requestId})`);
}

function loginSuccessRedirect(request: NextRequest) {
  const url = new URL("/auth/login", browserOrigin(request));
  url.searchParams.set("login", "success");
  return NextResponse.redirect(url, { status: 303 });
}

function safeRedirectUrl(
  value: FormDataEntryValue | null,
  origin: string,
): URL | null {
  const text = typeof value === "string" ? value : "";
  if (!text.startsWith("/")) return null;
  try {
    const url = new URL(text, origin);
    return url.origin === origin ? url : null;
  } catch {
    return null;
  }
}

function nextRedirect(request: NextRequest, url: URL | null) {
  if (!url) return loginSuccessRedirect(request);
  return NextResponse.redirect(url, { status: 303 });
}

function getAuthErrorMessage(message: string) {
  const normalizedMessage = message.toLowerCase();

  if (normalizedMessage.includes("invalid login credentials")) {
    return "账号或密码不正确，请检查后重试。";
  }

  if (normalizedMessage.includes("email not confirmed")) {
    return "邮箱尚未完成验证，请先完成邮箱验证。";
  }

  return "登录失败，请稍后再试。";
}

export const POST = withApiRoute(
  "auth.login.POST",
  async (request: NextRequest, _ctx, { requestId }) => {
    const csrfError = validateSameOriginRequest(request);
    if (csrfError) return csrfError;

    const { allowed } = await checkRateLimitForRequest(request, {
      scope: "login",
    });

    if (!allowed) {
      return loginRedirect(request, "登录尝试过于频繁，请稍后再试。");
    }

    const formData = await request.formData();
    const email = String(formData.get("email") || "").trim();
    const password = String(formData.get("password") || "");
    const next = safeRedirectUrl(formData.get("next"), browserOrigin(request));

    if (!email && !password) {
      return loginRedirect(request, "请输入邮箱和密码。");
    }

    if (!email) {
      return loginRedirect(request, "请输入邮箱。");
    }

    if (!password) {
      return loginRedirect(request, "请输入密码。");
    }

    const config = getInstallationConfig();
    if (config && config.provider !== "supabase") {
      const token = await authenticateSqlOwner(
        getApplicationExecutor(config),
        email,
        password,
      );
      if (!token)
        return loginRedirect(
          request,
          getAuthErrorMessage("Invalid login credentials"),
        );
      const response = nextRedirect(request, next);
      const secure =
        new URL(config.siteUrl || request.url).protocol === "https:";
      response.cookies.set(ownerSessionCookie(token, secure));
      return response;
    }

    const supabase = await createClient();
    const { data, error: authError } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (authError) {
      return loginRedirect(request, getAuthErrorMessage(authError.message));
    }

    const user = data.user;
    if (!user) {
      return loginInternalError(
        request,
        "LOGIN_MISSING_USER",
        new Error("Supabase did not return a user session."),
        requestId,
      );
    }

    const { data: adminProfile, error: adminLookupError } = await supabase
      .from("admin_profiles")
      .select("user_id")
      .eq("user_id", user.id)
      .maybeSingle();

    if (adminLookupError) {
      await supabase.auth.signOut();
      return loginInternalError(
        request,
        "ADMIN_LOOKUP_FAILED",
        adminLookupError,
        requestId,
      );
    }

    if (!adminProfile) {
      await supabase.auth.signOut();
      return loginRedirect(request, "您没有管理员权限。");
    }

    return nextRedirect(request, next);
  },
);
