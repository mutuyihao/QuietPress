import { getInstallationConfig } from "@/lib/install/config";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { createPublicDataClient } from "@/lib/db/public";
import { createRepositories } from "@/lib/db";
import {
  getPostCacheTag,
  POST_VISIBILITY_CACHE_TAG,
} from "@/lib/blog/cache-tags";
import type {
  ArchivePost,
  PostWithTags,
  Tag,
  TagWithPostCount,
  SiteSettings,
} from "@/lib/types";
import type { PaginatedResult } from "@/lib/db/types";

const POSTS_REVALIDATE_SECONDS = 300;
const TAXONOMY_REVALIDATE_SECONDS = 3600;
const SETTINGS_REVALIDATE_SECONDS = 3600;

const getPublicRepos = cache(async () => {
  const supabase = createPublicDataClient();
  return createRepositories(supabase);
});

const getPublishedPostsCached = unstable_cache(
  async (page = 1, pageSize = 10): Promise<PaginatedResult<PostWithTags>> => {
    const { posts } = await getPublicRepos();
    return posts.list(page, pageSize);
  },
  ["published-posts"],
  {
    tags: ["posts"],
    revalidate: POSTS_REVALIDATE_SECONDS,
  },
);

export const getPublishedPosts = cache((page = 1, pageSize = 10) =>
  getInstallationConfig()
    ? getPublishedPostsCached(page, pageSize)
    : Promise.resolve({ items: [], total: 0, page, pageSize, totalPages: 0 }),
);

const getPublishedPostSlugsCached = unstable_cache(
  async (): Promise<string[]> => {
    const { posts } = await getPublicRepos();
    return posts.listPublishedSlugs();
  },
  ["published-post-slugs"],
  {
    tags: ["posts"],
    revalidate: POSTS_REVALIDATE_SECONDS,
  },
);

export const getPublishedPostSlugs = cache(() =>
  getInstallationConfig() ? getPublishedPostSlugsCached() : Promise.resolve([]),
);

const getArchivePostsCached = unstable_cache(
  async (): Promise<ArchivePost[]> => {
    const { posts } = await getPublicRepos();
    return posts.listArchive();
  },
  ["archive-posts"],
  {
    tags: ["posts"],
    revalidate: POSTS_REVALIDATE_SECONDS,
  },
);

export const getArchivePosts = cache(() =>
  getInstallationConfig() ? getArchivePostsCached() : Promise.resolve([]),
);

export const getPostBySlug = cache((slug: string) =>
  unstable_cache(
    async (): Promise<PostWithTags | null> => {
      const { posts } = await getPublicRepos();
      return posts.getBySlug(slug);
    },
    ["published-post-by-slug", slug],
    {
      tags: [getPostCacheTag(slug), POST_VISIBILITY_CACHE_TAG],
      revalidate: POSTS_REVALIDATE_SECONDS,
    },
  )(),
);

const getPostsByTagCached = unstable_cache(
  async (tagSlug: string): Promise<PostWithTags[]> => {
    const { posts } = await getPublicRepos();
    return posts.listByTag(tagSlug);
  },
  ["posts-by-tag"],
  {
    tags: ["posts", "tags"],
    revalidate: POSTS_REVALIDATE_SECONDS,
  },
);

export const getPostsByTag = cache((tagSlug: string) =>
  getPostsByTagCached(tagSlug),
);

const getAllTagsCached = unstable_cache(
  async (): Promise<Tag[]> => {
    const { tags } = await getPublicRepos();
    return tags.list();
  },
  ["all-tags"],
  {
    tags: ["tags"],
    revalidate: TAXONOMY_REVALIDATE_SECONDS,
  },
);

export const getAllTags = cache(() =>
  getInstallationConfig() ? getAllTagsCached() : Promise.resolve([]),
);

const getTagsWithPostCountsCached = unstable_cache(
  async (): Promise<TagWithPostCount[]> => {
    const { tags } = await getPublicRepos();
    return tags.listWithPostCounts();
  },
  ["tags-with-post-counts"],
  {
    tags: ["posts", "tags"],
    revalidate: POSTS_REVALIDATE_SECONDS,
  },
);

export const getTagsWithPostCounts = cache(() =>
  getInstallationConfig() ? getTagsWithPostCountsCached() : Promise.resolve([]),
);

const getTagBySlugCached = unstable_cache(
  async (slug: string): Promise<Tag | null> => {
    const { tags } = await getPublicRepos();
    return tags.getBySlug(slug);
  },
  ["tag-by-slug"],
  {
    tags: ["tags"],
    revalidate: TAXONOMY_REVALIDATE_SECONDS,
  },
);

export const getTagBySlug = cache((slug: string) => getTagBySlugCached(slug));

const getSiteSettingsCached = unstable_cache(
  async (): Promise<SiteSettings | null> => {
    const { settings } = await getPublicRepos();
    return settings.get();
  },
  ["site-settings"],
  {
    tags: ["settings"],
    revalidate: SETTINGS_REVALIDATE_SECONDS,
  },
);

export const getSiteSettings = cache(() =>
  getInstallationConfig() ? getSiteSettingsCached() : Promise.resolve(null),
);
