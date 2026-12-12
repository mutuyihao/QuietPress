import { z } from "zod";

export const selectedPostsSchema = z
  .array(
    z.object({
      id: z.string().min(1).max(128),
      expectedVersion: z.string().uuid(),
    }),
  )
  .max(100)
  .transform((rows, ctx) => {
    const byId = new Map<string, string>();
    for (const { id, expectedVersion } of rows) {
      if (byId.has(id) && byId.get(id) !== expectedVersion) {
        ctx.addIssue({
          code: "custom",
          message: "同一篇文章包含不同的版本，请刷新后重选。",
        });
        return z.NEVER;
      }
      byId.set(id, expectedVersion);
    }
    return Array.from(byId, ([id, expectedVersion]) => ({
      id,
      expectedVersion,
    }));
  });

export const postOperationSchema = z.enum(["published", "archived", "delete"]);
export const postMutationSchema = z.discriminatedUnion("outcome", [
  z.object({ id: z.string(), slug: z.string(), outcome: z.literal("changed") }),
  z.object({ id: z.string(), outcome: z.literal("unchanged") }),
  z.object({ id: z.string(), outcome: z.literal("conflict") }),
  z.object({ id: z.string(), outcome: z.literal("missing") }),
]);
export type SelectedPost = z.infer<typeof selectedPostsSchema>[number];
export type PostOperation = z.infer<typeof postOperationSchema>;
export type PostMutation = z.infer<typeof postMutationSchema>;
