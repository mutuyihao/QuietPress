import { getInstallationConfig } from "@/lib/install/config";
import { getApplicationExecutor } from "@/lib/db/application";
import { OWNER_SESSION_COOKIE, revokeOwnerSession } from "@/lib/auth/owner";
import { createClient } from "@/lib/supabase/server";
import { NextRequest, NextResponse } from "next/server";
import { validateSameOriginRequest } from "@/lib/csrf";
import { withApiRoute } from "@/lib/api-response";

export const POST = withApiRoute(
  "auth.signout.POST",
  async (request: NextRequest) => {
    const csrfError = validateSameOriginRequest(request);
    if (csrfError) return csrfError;

    const response = NextResponse.redirect(
      new URL(
        "/auth/login",
        request.headers.get("origin") ||
          request.headers.get("referer") ||
          request.url,
      ),
      { status: 303 },
    );
    const config = getInstallationConfig();
    if (config && config.provider !== "supabase") {
      await revokeOwnerSession(
        getApplicationExecutor(config),
        request.cookies.get(OWNER_SESSION_COOKIE)?.value,
      );
      response.cookies.delete(OWNER_SESSION_COOKIE);
      return response;
    }
    const supabase = await createClient();
    await supabase.auth.signOut();
    return response;
  },
);
