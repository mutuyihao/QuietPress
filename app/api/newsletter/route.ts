import { NextRequest } from "next/server";
import { createServiceDataClient } from "@/lib/db/service";
import { checkRateLimitForRequest } from "@/lib/rate-limit";
import {
  apiError,
  apiInternalError,
  apiOk,
  withApiRoute,
} from "@/lib/api-response";
import { validateSameOriginRequest } from "@/lib/csrf";
import { readJsonObject } from "@/lib/api-request";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL_LENGTH = 320;

export const POST = withApiRoute(
  "newsletter.POST",
  async (request: NextRequest) => {
    const csrfError = validateSameOriginRequest(request);
    if (csrfError) return csrfError;

    try {
      const rateLimit = await checkRateLimitForRequest(request, {
        scope: "newsletter",
        maxRequests: 3,
        windowMs: 60 * 60_000,
      });

      if (!rateLimit.allowed) {
        return apiError(
          "RATE_LIMITED",
          "Too many subscription attempts. Please try again later.",
          429,
          {
            headers: { "Retry-After": String(rateLimit.retryAfter) },
          },
        );
      }

      const body = await readJsonObject(request);
      if (!body) {
        return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
      }

      const email = body.email;
      const normalizedEmail =
        typeof email === "string" ? email.toLowerCase().trim() : "";

      if (
        !normalizedEmail ||
        normalizedEmail.length > MAX_EMAIL_LENGTH ||
        !EMAIL_PATTERN.test(normalizedEmail)
      ) {
        return apiError(
          "INVALID_EMAIL",
          "Please provide a valid email address",
          400,
        );
      }

      const supabase = createServiceDataClient();

      const { error } = await supabase
        .from("newsletter_subscribers")
        .upsert(
          { email: normalizedEmail, status: "active" },
          { onConflict: "email" },
        );

      if (error) {
        if (error.code === "42P01") {
          return apiError(
            "MIGRATION_REQUIRED",
            "Initial database migration has not been applied.",
            503,
          );
        }
        return apiInternalError("SUBSCRIPTION_FAILED", error);
      }

      return apiOk({ accepted: true });
    } catch (err) {
      return apiInternalError("SUBSCRIPTION_FAILED", err);
    }
  },
);
