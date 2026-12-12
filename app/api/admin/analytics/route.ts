import { NextRequest } from "next/server";
import { getAdminSession } from "@/lib/admin-auth";
import {
  apiError,
  apiInternalError,
  apiOk,
  withApiRoute,
} from "@/lib/api-response";
import { enforceAdminRateLimit } from "@/lib/admin-rate-limit";

import { z } from "zod";

const dailyRows = z.array(
  z.object({
    view_date: z.string().date(),
    count: z.number().int().nonnegative().safe(),
  }),
);

const DEFAULT_ANALYTICS_DAYS = 30;
const MIN_ANALYTICS_DAYS = 1;
const MAX_ANALYTICS_DAYS = 365;

function isMissingAnalyticsSchema(error: { code?: string }): boolean {
  return error.code === "42P01" || error.code === "42883";
}

function parseAnalyticsDays(value: string | null): number | null {
  if (!value) return DEFAULT_ANALYTICS_DAYS;

  const days = Number(value);
  if (!Number.isInteger(days)) return null;
  if (days < MIN_ANALYTICS_DAYS || days > MAX_ANALYTICS_DAYS) return null;

  return days;
}

export const GET = withApiRoute(
  "admin.analytics.GET",
  async (request: NextRequest) => {
    const session = await getAdminSession();
    if (!session) {
      return apiError("UNAUTHORIZED", "Unauthorized", 401);
    }

    const rateLimitError = await enforceAdminRateLimit(session.user.id, {
      scope: "admin-analytics",
      windowMs: 60_000,
      maxRequests: 60,
      message: "Too many analytics requests. Please try again later.",
    });
    if (rateLimitError) return rateLimitError;

    const { searchParams } = request.nextUrl;
    const days = parseAnalyticsDays(searchParams.get("days"));
    if (!days) {
      return apiError(
        "INVALID_ANALYTICS_RANGE",
        `days must be an integer between ${MIN_ANALYTICS_DAYS} and ${MAX_ANALYTICS_DAYS}`,
        400,
      );
    }

    // The SQL adapters bucket events by UTC calendar date. Both bounds
    // are inclusive, and the browser must see the very same dates.
    const today = new Date();
    const dates = Array.from({ length: days }, (_, index) => {
      const day = new Date(today);
      day.setUTCDate(today.getUTCDate() - (days - 1 - index));
      return day.toISOString().slice(0, 10);
    });
    const startStr = dates[0];
    const endStr = dates[days - 1];

    try {
      const supabase = session.supabase;

      // Try to use the RPC function; return an empty state if the database bootstrap has not run.
      const { data: dailyViews, error } = await supabase.rpc(
        "get_daily_views",
        {
          start_date: startStr,
          end_date: endStr,
        },
      );

      if (error) {
        // Fallback: return empty data if view_events table doesn't exist yet
        if (isMissingAnalyticsSchema(error)) {
          return apiOk({
            dailyViews: [],
            topPosts: [],
            message:
              "初始数据库 migration 尚未执行。请检查 Vercel bootstrap 日志，或手动执行 supabase/migrations/202606020001_initial_release.sql。",
          });
        }
        return apiInternalError("ANALYTICS_LOAD_FAILED", error);
      }

      const { data: topPosts, error: topError } = await supabase.rpc(
        "get_top_posts_daily",
        {
          start_date: startStr,
          end_date: endStr,
          limit_count: 10,
        },
      );

      if (topError) return apiInternalError("ANALYTICS_LOAD_FAILED", topError);
      const counts = new Map(
        dailyRows.parse(dailyViews).map((row) => [row.view_date, row.count]),
      );
      return apiOk({
        dailyViews: dates.map((view_date) => ({
          view_date,
          count: counts.get(view_date) ?? 0,
        })),
        topPosts: topPosts || [],
      });
    } catch (err: unknown) {
      return apiInternalError("ANALYTICS_LOAD_FAILED", err);
    }
  },
);
