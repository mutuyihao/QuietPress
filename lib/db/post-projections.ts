/** Shared database projections for list reads; full content remains a separate model. */
export const POST_SUMMARY_COLUMNS = [
  "id",
  "title",
  "slug",
  "excerpt",
  "status",
  "reading_time_minutes",
  "views_count",
  "published_at",
  "created_at",
  "updated_at",
  "content_version",
] as const;

export const POST_SUMMARY_SELECT =
  "id,title,slug,excerpt,status,reading_time_minutes,views_count,published_at,created_at,updated_at,content_version,post_tags(tags(id,name,slug))";
