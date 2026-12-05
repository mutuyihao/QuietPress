import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { TagPostIndex } from "@/components/tag-post-index";
import { getPostsByTag, getTagBySlug } from "@/lib/queries";
import { tagPath } from "@/lib/route-segments";

export const revalidate = 300;
export const dynamicParams = true;

interface PageProps {
  params: Promise<{ slug: string; pageNumber: string }>;
}
function parsePageNumber(value: string) {
  const page = /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(page) && page > 0 ? page : null;
}

// Keep pages statically cacheable without prebuilding every tag/page combination.
export function generateStaticParams() {
  return [];
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { slug, pageNumber } = await params;
  const page = parsePageNumber(pageNumber);
  const tag = await getTagBySlug(slug);
  if (!tag || !page) return { title: "Tag Not Found" };
  const result = await getPostsByTag(tag.slug, page, 10);
  const basePath = tagPath(tag.slug);
  return {
    title: `${tag.name} - 第 ${page} 页`,
    description: `查看带有 ${tag.name} 标签的文章，第 ${page} 页。`,
    alternates: {
      canonical: page === 1 ? basePath : `${basePath}/page/${page}`,
      types: { "application/rss+xml": `${basePath}/rss.xml` },
    },
    pagination: {
      previous:
        page > 2
          ? `${basePath}/page/${page - 1}`
          : page === 2
            ? basePath
            : null,
      next: result.totalPages > page ? `${basePath}/page/${page + 1}` : null,
    },
  };
}

export default async function PaginatedTagPage({ params }: PageProps) {
  const { slug, pageNumber } = await params;
  const page = parsePageNumber(pageNumber);
  if (!page) notFound();
  const tag = await getTagBySlug(slug);
  if (!tag) notFound();
  if (page === 1) redirect(tagPath(tag.slug));
  const result = await getPostsByTag(tag.slug, page, 10);
  if (page > result.totalPages) notFound();
  return <TagPostIndex tag={tag} result={result} />;
}
