import { notFound, permanentRedirect } from "next/navigation";
import { Suspense } from "react";
import Link from "next/link";
import Image from "next/image";
import { coverImageSource, isSupportedCover } from "@/lib/storage/media-url";
import {
  getPostBySlug,
  getPublishedPostSlugs,
  getSiteSettings,
} from "@/lib/queries";
import {
  renderMarkdown,
  formatDate,
  removeDuplicateLeadingTitleHeading,
} from "@/lib/blog-utils";
import { getDefaultSiteUrl } from "@/lib/env";
import { getInstallationConfig, isReadOnlyPreview } from "@/lib/install/config";
import { DEFAULT_SITE_NAME } from "@/lib/site-defaults";
import { CodeBlockEnhancer } from "@/components/code-block-enhancer";
import { ViewCounter } from "@/components/view-counter";
import { ShareButton } from "@/components/share-button";
import { TOC } from "@/components/toc";
import { ArticleLD, BreadcrumbLD } from "@/components/json-ld";
import { RelatedPosts } from "@/components/related-posts";
import { CommentSection } from "@/components/comment-section";
import { getRelatedPosts } from "@/lib/related-posts";
import { logger } from "@/lib/logger";
import type { PostSummary } from "@/lib/types";
import {
  postPath,
  postUrl,
  routeSegmentsEquivalent,
  tagPath,
} from "@/lib/route-segments";
import type { Metadata } from "next";

export const revalidate = 86400;
export const dynamicParams = true;

interface PostPageProps {
  params: Promise<{ slug: string }>;
}

type LoadOutcome<T> = { ok: true; value: T } | { ok: false; error: unknown };

// Work that can outlive the main article path must have a rejection handler
// immediately, including when the article redirects, is missing, or fails.
function settle<T>(promise: Promise<T>): Promise<LoadOutcome<T>> {
  return promise.then(
    (value) => ({ ok: true, value }),
    (error: unknown) => ({ ok: false, error }),
  );
}

async function ArticleRecommendations({
  postId,
  result,
}: {
  postId: string;
  result: Promise<LoadOutcome<PostSummary[]>>;
}) {
  const outcome = await result;
  if (!outcome.ok) {
    logger.warn("related posts unavailable", { postId, err: outcome.error });
    return null;
  }
  return <RelatedPosts posts={outcome.value} />;
}

export async function generateStaticParams() {
  const slugs = await getPublishedPostSlugs();
  return slugs.map((slug) => ({ slug }));
}

export async function generateMetadata({
  params,
}: PostPageProps): Promise<Metadata> {
  const { slug } = await params;
  const [post, settings] = await Promise.all([
    Promise.resolve().then(() => getPostBySlug(slug)),
    Promise.resolve().then(() => getSiteSettings()),
  ]);

  if (!post) return { title: "Post Not Found" };

  const title = post.seo_title || post.title;
  const description =
    post.seo_description ||
    post.excerpt ||
    `${post.title} - ${settings?.site_name || DEFAULT_SITE_NAME}`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "article",
      publishedTime: post.published_at || undefined,
      images: post.cover_image_url
        ? [{ url: post.cover_image_url, width: 1200, height: 630 }]
        : undefined,
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: post.cover_image_url ? [post.cover_image_url] : undefined,
    },
    robots: post.noindex ? { index: false } : undefined,
    alternates: post.canonical_url
      ? { canonical: post.canonical_url }
      : undefined,
  };
}

export default async function PostPage({ params }: PostPageProps) {
  const { slug } = await params;
  const settingsPromise = settle(
    Promise.resolve().then(() => getSiteSettings()),
  );
  const post = await Promise.resolve().then(() => getPostBySlug(slug));

  if (!post) {
    notFound();
  }

  if (!routeSegmentsEquivalent(slug, post.slug)) {
    permanentRedirect(postPath(post.slug));
  }

  const contentMarkdown = removeDuplicateLeadingTitleHeading(
    post.content_markdown,
    post.title,
  );
  const relatedPosts = settle(
    Promise.resolve().then(() =>
      getRelatedPosts(
        post.id,
        post.tags.map((tag) => tag.id),
        3,
      ),
    ),
  );
  const [renderedContent, settings] = await Promise.all([
    Promise.resolve().then(() => renderMarkdown(contentMarkdown)),
    settingsPromise.then((outcome) => {
      if (!outcome.ok) throw outcome.error;
      return outcome.value;
    }),
  ]);
  const commentsEnabled = settings?.comments_enabled ?? true;
  const readOnly = isReadOnlyPreview(getInstallationConfig());
  const siteUrl = settings?.base_url || getDefaultSiteUrl();

  return (
    <article className="max-w-[640px] mx-auto px-6 py-16 sm:py-20 relative">
      <ArticleLD post={post} settings={settings} />
      <BreadcrumbLD
        items={[
          {
            name: settings?.site_name || DEFAULT_SITE_NAME,
            url: siteUrl.replace(/\/+$/, ""),
          },
          { name: post.title, url: postUrl(siteUrl, post.slug) },
        ]}
      />
      <CodeBlockEnhancer />
      {!readOnly && <ViewCounter postId={post.id} />}
      <TOC headings={renderedContent.headings} />
      <header className="mb-12 sm:mb-16">
        <div className="flex items-center gap-2 text-[13px] tracking-wide text-muted-foreground tabular-nums">
          <time dateTime={post.published_at || post.created_at}>
            {formatDate(post.published_at || post.created_at)}
          </time>
          <span aria-hidden="true">·</span>
          <span>{post.reading_time_minutes} 分钟阅读</span>
          {post.views_count !== undefined && post.views_count > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span>{post.views_count} 次浏览</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <ShareButton key={post.id} />
        </div>
        <h1 className="mt-4 w-full font-serif text-[1.75rem] sm:text-[2rem] font-bold text-foreground/85 leading-tight tracking-tight">
          {post.title}
        </h1>
        {post.tags.length > 0 && (
          <div className="mt-5 flex flex-wrap gap-3">
            {post.tags.map((tag) => (
              <Link
                key={tag.id}
                href={tagPath(tag.slug)}
                className="nav-link text-[12px] tracking-wide text-muted-foreground transition-editorial hover:text-foreground"
              >
                {tag.name}
              </Link>
            ))}
          </div>
        )}
      </header>

      {post.cover_image_url &&
        isSupportedCover(
          post.cover_image_url,
          siteUrl,
          getDefaultSiteUrl(),
        ) && (
          <div className="mb-12 sm:mb-16 overflow-hidden rounded-lg border border-border/30 aspect-video relative">
            <Image
              src={coverImageSource(
                post.cover_image_url,
                siteUrl,
                getDefaultSiteUrl(),
              )}
              alt={post.title}
              fill
              className="object-cover transition-transform duration-700 ease-out hover:scale-[1.02]"
              priority
              sizes="(max-width: 768px) 100vw, 720px"
            />
          </div>
        )}

      <div
        className="prose-editorial"
        dangerouslySetInnerHTML={{ __html: renderedContent.html }}
      />

      <Suspense fallback={null}>
        <ArticleRecommendations postId={post.id} result={relatedPosts} />
      </Suspense>
      {commentsEnabled && (
        <CommentSection key={post.id} postId={post.id} readOnly={readOnly} />
      )}

      <footer className="mt-16 sm:mt-20 pt-10 border-t border-border/40">
        <Link
          href="/"
          className="nav-link inline-flex items-center gap-2 text-[13px] tracking-wide text-muted-foreground transition-editorial hover:text-foreground group"
        >
          <span
            className="transition-transform duration-300 ease-out group-hover:-translate-x-1"
            aria-hidden="true"
          >
            ←
          </span>
          <span>返回</span>
        </Link>
      </footer>
    </article>
  );
}
