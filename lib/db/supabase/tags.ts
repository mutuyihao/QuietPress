import type { DataClient } from "@/lib/db/data-client";
import type { Tag, TagWithPostCount } from "@/lib/types";
import type { TagRepository } from "../types";
import { getRouteSegmentVariants } from "@/lib/route-segments";

export class SupabaseTagRepository implements TagRepository {
  constructor(private supabase: DataClient) {}

  async list(): Promise<Tag[]> {
    const { data: tags, error } = await this.supabase
      .from("tags")
      .select("*")
      .order("name", { ascending: true });

    if (error) throw new Error(error.message);
    if (!tags) return [];
    return tags;
  }

  async listWithPostCounts(): Promise<TagWithPostCount[]> {
    const { data, error } = await this.supabase.rpc(
      "quietpress_public_tag_counts",
    );
    if (error) throw new Error(error.message);
    if (!Array.isArray(data)) throw new Error("Invalid public tag counts");
    return data.map((tag: TagWithPostCount) => {
      const count = Number(tag.post_count);
      if (!Number.isSafeInteger(count) || count < 0)
        throw new Error("Invalid public tag count");
      return {
        id: tag.id,
        name: tag.name,
        slug: tag.slug,
        created_at: tag.created_at,
        post_count: count,
      };
    });
  }

  async getBySlug(slug: string): Promise<Tag | null> {
    const slugVariants = getRouteSegmentVariants(slug);

    const { data: tags, error } = await this.supabase
      .from("tags")
      .select("*")
      .in("slug", slugVariants);

    if (error) throw new Error(error.message);
    const bySlug = new Map((tags ?? []).map((tag) => [tag.slug, tag]));
    for (const variant of slugVariants) {
      const tag = bySlug.get(variant);
      if (tag) return tag;
    }
    return null;
  }

  async create(name: string, slug: string): Promise<Tag> {
    const { data: tag, error } = await this.supabase
      .from("tags")
      .insert({ name, slug })
      .select()
      .single();

    if (error) throw new Error(error.message);
    return tag;
  }

  async update(id: string, name: string, slug: string): Promise<Tag> {
    const { data: tag, error } = await this.supabase
      .from("tags")
      .update({ name, slug })
      .eq("id", id)
      .select()
      .single();

    if (error) throw new Error(error.message);
    return tag;
  }

  async delete(id: string): Promise<{ slug: string | null }> {
    const { data: tag } = await this.supabase
      .from("tags")
      .select("slug")
      .eq("id", id)
      .single();

    const { error } = await this.supabase.from("tags").delete().eq("id", id);

    if (error) throw new Error(error.message);
    return { slug: tag?.slug ?? null };
  }
}
