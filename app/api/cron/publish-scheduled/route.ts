import { createHash, timingSafeEqual } from "node:crypto";
import { createServiceDataClient } from "@/lib/db/service";
import {
  apiError,
  apiInternalError,
  apiOk,
  withApiRoute,
} from "@/lib/api-response";
import { revalidatePostVisibility } from "@/lib/blog/revalidation";
import { logAdminAction } from "@/lib/audit-log";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

function isValidCronAuthorization(
  authHeader: string | null,
  cronSecret: string,
): boolean {
  const match = authHeader?.match(/^Bearer\s+(.+)$/i);
  if (!match?.[1]) return false;
  return timingSafeEqual(sha256(match[1]), sha256(cronSecret));
}

export const GET = withApiRoute(
  "cron.publish-scheduled.GET",
  async (request: Request) => {
    const authHeader = request.headers.get("authorization");
    const cronSecret = process.env.CRON_SECRET;

    if (!cronSecret || !isValidCronAuthorization(authHeader, cronSecret)) {
      return apiError("UNAUTHORIZED", "Unauthorized", 401);
    }

    try {
      const supabase = createServiceDataClient();

      const { data: scheduledPosts, error: updateError } = await supabase
        .from("posts")
        .update({ status: "published" })
        .eq("status", "scheduled")
        .lte("published_at", new Date().toISOString())
        .select("id, title, slug");

      if (updateError) {
        return apiInternalError("SCHEDULED_PUBLISH_FAILED", updateError);
      }

      if (!scheduledPosts || scheduledPosts.length === 0) {
        logger.info("scheduled publication heartbeat", { published: 0 });
        return apiOk({
          published: 0,
          message: "No scheduled posts to publish",
        });
      }

      revalidatePostVisibility(scheduledPosts.map((post) => post.slug));

      await logAdminAction(supabase, {
        action: "cron.publish_scheduled",
        entityType: "post",
        metadata: {
          published: scheduledPosts.length,
          postIds: scheduledPosts.map((post) => post.id),
        },
        request,
        userId: null,
      });

      logger.info("scheduled publication heartbeat", {
        published: scheduledPosts.length,
      });

      return apiOk({
        published: scheduledPosts.length,
        posts: scheduledPosts.map((p) => ({
          id: p.id,
          title: p.title,
          slug: p.slug,
        })),
      });
    } catch (err: unknown) {
      return apiInternalError("SCHEDULED_PUBLISH_FAILED", err);
    }
  },
);
