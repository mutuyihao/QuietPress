import type {
  ArchivePost,
  PostWithTags,
  Tag,
  TagWithPostCount,
  SiteSettings,
  PostStatus,
} from "@/lib/types";

export interface CreatePostInput {
  title: string;
  slug: string;
  excerpt: string | null;
  contentMarkdown: string;
  coverImageUrl: string | null;
  status: PostStatus;
  seoTitle: string | null;
  seoDescription: string | null;
  canonicalUrl: string | null;
  noindex: boolean;
  readingTimeMinutes: number;
  publishedAt: string | null;
  authorId: string;
  tagIds: string[];
}

export interface UpdatePostInput {
  title?: string;
  slug?: string;
  excerpt?: string | null;
  contentMarkdown?: string;
  coverImageUrl?: string | null;
  status?: PostStatus;
  seoTitle?: string | null;
  seoDescription?: string | null;
  canonicalUrl?: string | null;
  noindex?: boolean;
  readingTimeMinutes?: number;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export type SiteSettingsUpdateInput = Partial<Omit<SiteSettings, "id">>;

export type ChangedPost = { id: string; slug: string };

export interface PostRepository {
  list(
    page?: number,
    pageSize?: number,
  ): Promise<PaginatedResult<PostWithTags>>;
  listAdmin(
    page?: number,
    pageSize?: number,
  ): Promise<PaginatedResult<PostWithTags>>;
  listAll(): Promise<PostWithTags[]>;
  listArchive(): Promise<ArchivePost[]>;
  listPublishedSlugs(): Promise<string[]>;
  findSlugsByPrefix(prefix: string, excludingId?: string): Promise<string[]>;
  getBySlug(slug: string): Promise<PostWithTags | null>;
  getBySlugAny(slug: string): Promise<PostWithTags | null>;
  getById(id: string): Promise<PostWithTags | null>;
  listByTag(tagSlug: string): Promise<PostWithTags[]>;
  search(query: string): Promise<PostWithTags[]>;
  searchAdmin(
    query: string,
    status?: PostStatus | "all",
    limit?: number,
  ): Promise<PostWithTags[]>;
  create(input: CreatePostInput): Promise<{ id: string }>;
  saveEdit(
    id: string,
    input: UpdatePostInput,
    editorId: string,
    tagIds: string[] | null,
  ): Promise<void>;
  delete(id: string): Promise<{ slug: string | null }>;
  updateStatus(ids: string[], status: PostStatus): Promise<ChangedPost[]>;
  deleteBatch(ids: string[]): Promise<ChangedPost[]>;
  incrementViews(id: string): Promise<void>;
  getSlug(id: string): Promise<string | null>;
}

export interface TagRepository {
  list(): Promise<Tag[]>;
  listWithPostCounts(): Promise<TagWithPostCount[]>;
  getBySlug(slug: string): Promise<Tag | null>;
  create(name: string, slug: string): Promise<Tag>;
  update(id: string, name: string, slug: string): Promise<Tag>;
  delete(id: string): Promise<{ slug: string | null }>;
}

export interface SettingsRepository {
  get(): Promise<SiteSettings | null>;
  upsert(data: SiteSettingsUpdateInput): Promise<void>;
}

export interface Repositories {
  posts: PostRepository;
  tags: TagRepository;
  settings: SettingsRepository;
}
