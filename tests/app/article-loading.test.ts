import {
  createElement,
  isValidElement,
  Suspense,
  type ReactElement,
  type ReactNode,
} from "react";
import { renderToPipeableStream } from "react-dom/server";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import PostPage, { generateMetadata } from "@/app/(public)/posts/[slug]/page";
import { RelatedPosts } from "@/components/related-posts";
import type { PostWithTags, PostSummary } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  settings: vi.fn(),
  markdown: vi.fn(),
  related: vi.fn(),
  warn: vi.fn(),
}));
vi.mock("@/lib/queries", () => ({
  getPostBySlug: mocks.post,
  getSiteSettings: mocks.settings,
  getPublishedPostSlugs: vi.fn(),
}));
vi.mock("@/lib/related-posts", () => ({ getRelatedPosts: mocks.related }));
vi.mock("@/lib/blog-utils", () => ({
  renderMarkdown: mocks.markdown,
  formatDate: () => "2026-12-05",
  removeDuplicateLeadingTitleHeading: (value: string) => value,
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: mocks.warn } }));
vi.mock("@/lib/install/config", () => ({
  getInstallationConfig: () => ({}),
  isReadOnlyPreview: () => false,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  permanentRedirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock("next/link", () => ({
  default: (props: { children?: ReactNode; href: string }) =>
    createElement("a", props, props.children),
}));
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/components/json-ld", () => ({
  ArticleLD: () => null,
  BreadcrumbLD: () => null,
}));
vi.mock("@/components/code-block-enhancer", () => ({
  CodeBlockEnhancer: () => null,
}));
vi.mock("@/components/view-counter", () => ({ ViewCounter: () => null }));
vi.mock("@/components/share-button", () => ({ ShareButton: () => null }));
vi.mock("@/components/toc", () => ({ TOC: () => null }));
vi.mock("@/components/comment-section", () => ({ CommentSection: () => null }));

const post: PostWithTags = {
  id: "post",
  title: "Article title",
  slug: "article",
  content_markdown: "First paragraph",
  excerpt: "Article excerpt",
  cover_image_url: null,
  status: "published",
  seo_title: null,
  seo_description: null,
  canonical_url: null,
  noindex: false,
  reading_time_minutes: 2,
  views_count: 3,
  author_id: null,
  published_at: "2026-12-05T00:00:00Z",
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-05T00:00:00Z",
  tags: [
    {
      id: "tag",
      name: "Writing",
      slug: "writing",
      created_at: "2026-12-01T00:00:00Z",
    },
  ],
};
const recommended: PostSummary = {
  id: "related",
  title: "Related article",
  slug: "related",
  excerpt: "Related excerpt",
  status: "published",
  reading_time_minutes: 1,
  views_count: 0,
  published_at: "2026-12-04T00:00:00Z",
  created_at: "2026-12-04T00:00:00Z",
  updated_at: "2026-12-04T00:00:00Z",
  tags: [],
};
const settings = {
  site_name: "QuietPress",
  base_url: "https://blog.example",
  comments_enabled: true,
};
const rendered = { html: "<p>First paragraph is ready</p>", headings: [] };
const params = () => ({ params: Promise.resolve({ slug: "article" }) });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));
type Element = ReactElement<{ children?: ReactNode; [key: string]: unknown }>;
function findElement(
  node: ReactNode,
  predicate: (element: Element) => boolean,
): Element | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, predicate);
      if (found) return found;
    }
  } else if (isValidElement(node)) {
    const element = node as Element;
    if (predicate(element)) return element;
    return findElement(element.props.children, predicate);
  }
  return null;
}
async function recommendations(page: ReactNode) {
  const boundary = findElement(page, (element) => element.type === Suspense)!;
  expect(boundary).not.toBeNull();
  const child = boundary.props.children as Element;
  const render = child.type as (
    props: Element["props"],
  ) => Promise<ReactElement<{ posts: PostSummary[] }> | null>;
  return render(child.props);
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.post.mockResolvedValue(post);
  mocks.settings.mockResolvedValue(settings);
  mocks.markdown.mockResolvedValue(rendered);
  mocks.related.mockResolvedValue([]);
});

describe("article loading concurrency", () => {
  it("starts settings and article reads together, then starts markdown and recommendations before settings finishes", async () => {
    const postGate = deferred<PostWithTags>();
    const settingsGate = deferred<typeof settings>();
    const markdownGate = deferred<typeof rendered>();
    const relatedGate = deferred<PostSummary[]>();
    mocks.post.mockReturnValue(postGate.promise);
    mocks.settings.mockReturnValue(settingsGate.promise);
    mocks.markdown.mockReturnValue(markdownGate.promise);
    mocks.related.mockReturnValue(relatedGate.promise);
    const pagePromise = PostPage(params());
    try {
      await tick();
      expect(mocks.post).toHaveBeenCalledWith("article");
      expect(mocks.settings).toHaveBeenCalledOnce();
      postGate.resolve(post);
      await tick();
      expect(mocks.markdown).toHaveBeenCalledWith(post.content_markdown);
      expect(mocks.related).toHaveBeenCalledWith(post.id, ["tag"], 3);
      settingsGate.resolve(settings);
      markdownGate.resolve(rendered);
      const page = await Promise.race([pagePromise, tick().then(() => null)]);
      expect(page).not.toBeNull();
      expect(
        findElement(
          page,
          (element) => element.props.dangerouslySetInnerHTML !== undefined,
        )?.props.dangerouslySetInnerHTML,
      ).toEqual({ __html: rendered.html });
    } finally {
      postGate.resolve(post);
      settingsGate.resolve(settings);
      markdownGate.resolve(rendered);
      relatedGate.resolve([]);
    }
  });

  it("streams the article shell while slow recommendations remain suspended", async () => {
    const relatedGate = deferred<PostSummary[]>();
    mocks.related.mockReturnValue(relatedGate.promise);
    const page = await PostPage(params());
    const shell = deferred<void>();
    const finished = deferred<void>();
    const output = new PassThrough();
    let html = "";
    const errors: unknown[] = [];
    output.on("data", (chunk) => {
      html += String(chunk);
    });
    output.on("end", () => finished.resolve());
    const stream = renderToPipeableStream(page, {
      onShellReady() {
        stream.pipe(output);
        shell.resolve();
      },
      onShellError(error) {
        shell.reject(error);
      },
      onError(error) {
        errors.push(error);
      },
    });
    try {
      await shell.promise;
      await tick();
      expect(html).toContain("First paragraph is ready");
      expect(html).toContain("Article title");
      expect(html).not.toContain("Related article");
      relatedGate.resolve([recommended]);
      await finished.promise;
      expect(html).toContain("Related article");
      expect(errors).toEqual([]);
    } finally {
      relatedGate.resolve([]);
      stream.abort();
      output.destroy();
    }
  });

  it("reads article metadata and site settings concurrently", async () => {
    const postGate = deferred<PostWithTags>();
    const settingsGate = deferred<typeof settings>();
    mocks.post.mockReturnValue(postGate.promise);
    mocks.settings.mockReturnValue(settingsGate.promise);
    const metadataPromise = generateMetadata(params());
    await tick();
    expect(mocks.post).toHaveBeenCalledOnce();
    expect(mocks.settings).toHaveBeenCalledOnce();
    postGate.resolve(post);
    settingsGate.resolve(settings);
    expect(await metadataPromise).toMatchObject({
      title: post.title,
      description: post.excerpt,
    });
  });

  it("degrades recommendation errors at their boundary and allows a later successful result", async () => {
    const error = new Error("recommendations unavailable");
    mocks.related.mockRejectedValueOnce(error);
    const page = await PostPage(params());
    expect(await recommendations(page)).toBeNull();
    expect(mocks.warn).toHaveBeenCalledWith("related posts unavailable", {
      postId: post.id,
      err: error,
    });
    mocks.related.mockResolvedValueOnce([recommended]);
    const next = await recommendations(await PostPage(params()));
    expect(next?.type).toBe(RelatedPosts);
    expect(next?.props.posts).toEqual([recommended]);
    expect(mocks.related).toHaveBeenCalledTimes(2);
  });

  it("keeps main article failures visible while already-started recommendation rejection stays handled", async () => {
    const relatedGate = deferred<PostSummary[]>();
    mocks.related.mockReturnValue(relatedGate.promise);
    mocks.markdown.mockRejectedValueOnce(
      new Error("markdown rendering failed"),
    );
    await expect(PostPage(params())).rejects.toThrow(
      "markdown rendering failed",
    );
    relatedGate.reject(new Error("late recommendation failure"));
    await tick();
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("propagates article and settings errors instead of producing an empty article", async () => {
    mocks.post.mockRejectedValueOnce(new Error("article read failed"));
    mocks.settings.mockRejectedValueOnce(new Error("settings also failed"));
    await expect(PostPage(params())).rejects.toThrow("article read failed");
    await tick();
    expect(mocks.markdown).not.toHaveBeenCalled();
    mocks.settings.mockRejectedValueOnce(new Error("settings failed"));
    await expect(PostPage(params())).rejects.toThrow("settings failed");
  });

  it("preserves 404 and permanent old-link redirects without starting article rendering", async () => {
    mocks.post.mockResolvedValueOnce(null);
    mocks.settings.mockRejectedValueOnce(new Error("unused settings failed"));
    await expect(PostPage(params())).rejects.toThrow("NOT_FOUND");
    mocks.post.mockResolvedValueOnce({ ...post, slug: "canonical" });
    mocks.settings.mockRejectedValueOnce(new Error("unused settings failed"));
    await expect(
      PostPage({ params: Promise.resolve({ slug: "old-link" }) }),
    ).rejects.toThrow("REDIRECT:/posts/canonical");
    await tick();
    expect(mocks.markdown).not.toHaveBeenCalled();
    expect(mocks.related).not.toHaveBeenCalled();
  });
});
