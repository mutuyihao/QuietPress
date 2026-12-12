import type {
  SelectedPost,
  PostOperation,
  PostMutation,
} from "./selected-posts";
import type {
  ArchivePost,
  PostWithTags,
  PostSummary,
  SearchPostResult,
  SitemapEntry,
  Tag,
  TagWithPostCount,
  SiteSettings,
  PostStatus,
} from "@/lib/types";
import type {
  CreatePostWriteOptions,
  PostWriteResult,
  UpdatePostWriteOptions,
} from "@/lib/post-write";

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
  publishedAt?: string | null;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface AdminPostFilters {
  query?: string;
  status?: PostStatus | "all";
}

export interface AdminPostPage extends PaginatedResult<PostSummary> {
  /** Counts match the search query across all pages, before the status filter. */
  statusCounts: Record<PostStatus | "all", number>;
}

export type SiteSettingsUpdateInput = Partial<Omit<SiteSettings, "id">>;

export type ChangedPost = { id: string; slug: string };

export interface PostRepository {
  mutateSelected(
    targets: SelectedPost[],
    operation: PostOperation,
  ): Promise<PostMutation[]>;
  list(page?: number, pageSize?: number): Promise<PaginatedResult<PostSummary>>;
  listAdmin(
    page?: number,
    pageSize?: number,
    filters?: AdminPostFilters,
  ): Promise<AdminPostPage>;
  listAll(): Promise<PostWithTags[]>;
  listArchive(): Promise<ArchivePost[]>;
  listSitemap(): Promise<SitemapEntry[]>;
  listPublishedSlugs(): Promise<string[]>;
  findSlugsByPrefix(prefix: string, excludingId?: string): Promise<string[]>;
  getBySlug(slug: string): Promise<PostWithTags | null>;
  getBySlugAny(slug: string): Promise<PostWithTags | null>;
  getById(id: string): Promise<PostWithTags | null>;
  listByTag(
    tagSlug: string,
    page?: number,
    pageSize?: number,
  ): Promise<PaginatedResult<PostSummary>>;
  search(query: string): Promise<SearchPostResult[]>;
  searchAdmin(
    query: string,
    status?: PostStatus | "all",
    limit?: number,
  ): Promise<PostSummary[]>;
  create(
    input: CreatePostInput,
    options?: CreatePostWriteOptions,
  ): Promise<PostWriteResult>;
  readWriteReceipt(
    editorId: string,
    requestId: string,
    requestHash: string,
  ): Promise<PostWriteResult | null>;
  saveEdit(
    id: string,
    input: UpdatePostInput,
    editorId: string,
    tagIds: string[] | null,
    options: UpdatePostWriteOptions,
  ): Promise<PostWriteResult>;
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
