import { NextRequest, NextResponse } from "next/server";
import {
  exchangeAuthorizationCode,
  getMcpClientByClientId,
  getMcpEnabled,
  rotateRefreshToken,
  scopesToString,
} from "@/lib/mcp/store";
import {
  assertMcpResource,
  getMcpResourceUrl,
  isRegisteredRedirectUri,
} from "@/lib/mcp/oauth";
import { createServiceDataClient } from "@/lib/db/service";
import { withApiRoute } from "@/lib/api-response";
import { logger } from "@/lib/logger";

export const runtime = "nodejs";

function oauthError(error: string, description: string, status = 400) {
  return NextResponse.json(
    { error, error_description: description },
    { status },
  );
}

function getResource(request: NextRequest, value: string | null): string {
  return value || getMcpResourceUrl(request.nextUrl.origin);
}

function getSafeTokenErrorDescription(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const safeMessages = [
    "Invalid authorization code",
    "Authorization code already used",
    "Authorization code expired",
    "Authorization code client mismatch",
    "Authorization code redirect URI mismatch",
    "Authorization code resource mismatch",
    "Unsupported PKCE method",
    "Invalid PKCE verifier",
    "Invalid refresh token",
    "Refresh token revoked",
    "Refresh token expired",
    "Refresh token client mismatch",
    "Refresh token resource mismatch",
    "OAuth client disabled",
    "Admin access has been revoked",
  ];

  return safeMessages.includes(message) ? message : "Token exchange failed";
}

export const POST = withApiRoute(
  "oauth.token.POST",
  async (request: NextRequest) => {
    try {
      const formData = await request.formData();
      const grantType = String(formData.get("grant_type") || "");
      const clientId = String(formData.get("client_id") || "");
      const resource = getResource(
        request,
        String(formData.get("resource") || ""),
      );

      if (!clientId)
        return oauthError("invalid_request", "client_id is required");
      try {
        assertMcpResource(request.nextUrl.origin, resource);
      } catch (error) {
        return oauthError(
          "invalid_target",
          error instanceof Error ? error.message : "Invalid resource",
        );
      }

      const service = createServiceDataClient();
      const enabled = await getMcpEnabled(service);
      if (!enabled)
        return oauthError(
          "temporarily_unavailable",
          "Remote MCP is disabled",
          503,
        );

      const client = await getMcpClientByClientId(service, clientId);
      if (!client || !client.enabled)
        return oauthError(
          "invalid_client",
          "OAuth client is not available",
          401,
        );

      if (grantType === "authorization_code") {
        const code = String(formData.get("code") || "");
        const redirectUri = String(formData.get("redirect_uri") || "");
        const codeVerifier = String(formData.get("code_verifier") || "");

        if (!code || !redirectUri || !codeVerifier) {
          return oauthError(
            "invalid_request",
            "code, redirect_uri, and code_verifier are required",
          );
        }
        if (!isRegisteredRedirectUri(redirectUri, client.redirect_uris)) {
          return oauthError(
            "invalid_grant",
            "redirect_uri is not registered for this client",
          );
        }

        const token = await exchangeAuthorizationCode(service, {
          code,
          clientId,
          redirectUri,
          codeVerifier,
          resource,
        });

        return NextResponse.json({
          access_token: token.accessToken,
          refresh_token: token.refreshToken,
          token_type: "Bearer",
          expires_in: token.expiresIn,
          scope: scopesToString(token.scopes),
        });
      }

      if (grantType === "refresh_token") {
        const refreshToken = String(formData.get("refresh_token") || "");
        if (!refreshToken)
          return oauthError("invalid_request", "refresh_token is required");

        const token = await rotateRefreshToken(service, {
          refreshToken,
          clientId,
          resource,
        });

        return NextResponse.json({
          access_token: token.accessToken,
          refresh_token: token.refreshToken,
          token_type: "Bearer",
          expires_in: token.expiresIn,
          scope: scopesToString(token.scopes),
        });
      }

      return oauthError(
        "unsupported_grant_type",
        "Only authorization_code and refresh_token are supported",
      );
    } catch (error) {
      logger.warn("oauth token exchange failed", { err: error });
      return oauthError("invalid_grant", getSafeTokenErrorDescription(error));
    }
  },
);
