import { z } from "zod";
import {
  authorNameStringSchema,
  imageCompressionQualitySchema,
  imageDimensionSchema,
  imageUploadMaxSizeMbSchema,
  optionalHttpUrlSchema,
  siteDescriptionStringSchema,
  siteNameStringSchema,
} from "@/lib/validation";

// The same allowlist validates tool arguments and native SQL column names.
export const mcpSettingsPatch = z
  .object({
    site_name: siteNameStringSchema.optional(),
    site_description: siteDescriptionStringSchema.optional(),
    base_url: optionalHttpUrlSchema.nullable().optional(),
    author_name: authorNameStringSchema.optional(),
    default_og_image_url: optionalHttpUrlSchema.nullable().optional(),
    comments_enabled: z.boolean().optional(),
    image_upload_max_size_mb: imageUploadMaxSizeMbSchema.optional(),
    image_compression_enabled: z.boolean().optional(),
    image_compression_quality: imageCompressionQualitySchema.optional(),
    image_max_width: imageDimensionSchema.optional(),
    image_max_height: imageDimensionSchema.optional(),
    about_content: z.string().optional(),
    social_links: z.record(z.string()).optional(),
  })
  .strict();

const uuid = z
  .string()
  .uuid()
  .transform((s) => s.toLowerCase());
export const mcpMutation = z.discriminatedUnion("action", [
  z
    .object({
      action: z.enum(["publish_post", "archive_post", "delete_post"]),
      id: uuid,
      expected_version: uuid.optional(),
    })
    .strict(),
  z
    .object({ action: z.enum(["delete_tag", "delete_comment"]), id: uuid })
    .strict(),
  z
    .object({
      action: z.literal("update_site_settings"),
      patch: mcpSettingsPatch.refine(
        (fields) => Object.keys(fields).length > 0,
      ),
    })
    .strict(),
]);

export type McpMutation = z.infer<typeof mcpMutation>;
