import { notFound } from "next/navigation";
import { getAllTags, getPostsByTag, getTagBySlug } from "@/lib/queries";
import { TagPostIndex } from "@/components/tag-post-index";
import { tagPath } from "@/lib/route-segments";
import type { Metadata } from "next";

export const revalidate = 3600;
export const dynamicParams = true;

interface TagPageProps {
  params: Promise<{ slug: string }>;
}

export async function generateStaticParams() {
  const tags = await getAllTags();
  return tags.map((tag) => ({ slug: tag.slug }));
}

export async function generateMetadata({
  params,
}: TagPageProps): Promise<Metadata> {
  const { slug } = await params;
  const tag = await getTagBySlug(slug);

  if (!tag) return { title: "Tag Not Found" };

  return {
    title: `${tag.name}`,
    description: `查看所有带有 ${tag.name} 标签的文章。`,
    alternates: {
      types: {
        "application/rss+xml": `${tagPath(tag.slug)}/rss.xml`,
      },
    },
  };
}

export default async function TagPage({ params }: TagPageProps) {
  const { slug } = await params;
  const tag = await getTagBySlug(slug);

  if (!tag) {
    notFound();
  }

  const result = await getPostsByTag(slug, 1, 10);
  return <TagPostIndex tag={tag} result={result} />;
}
