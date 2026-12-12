import { describe, expect, it, vi } from "vitest";
import { SupabasePostRepository } from "@/lib/db/supabase/posts";
import type { CreatePostInput } from "@/lib/db/types";
import { PostWriteError } from "@/lib/post-write";

const requestId = "11111111-1111-4111-8111-111111111111";
const expectedVersion = "22222222-2222-4222-8222-222222222222";
const contentVersion = "33333333-3333-4333-8333-333333333333";
const input: CreatePostInput = {
  title: "Same article",
  slug: "same-article",
  excerpt: null,
  contentMarkdown: "Body",
  coverImageUrl: null,
  status: "published",
  seoTitle: null,
  seoDescription: null,
  canonicalUrl: null,
  noindex: false,
  readingTimeMinutes: 1,
  publishedAt: "2026-01-01T00:00:00Z",
  authorId: "owner",
  tagIds: ["b", "a", "a"],
};

function repository() {
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => ({
    data: {
      ok: true,
      postId: args.post_id,
      slug: "saved-slug",
      contentVersion,
      replayed: true,
    },
    error: null,
  }));
  return { rpc, posts: new SupabasePostRepository({ rpc } as never) };
}

describe("post write request identity", () => {
  it("normalizes UUID case before hashing and calling any database provider", async () => {
    const { posts, rpc } = repository();
    const upperId = "ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF";
    const upperVersion = "BCDEFABC-DEFA-4BCD-8EFA-BCDEFABCDEF0";
    const lowerId = upperId.toLowerCase();
    const source = { ...input, authorId: upperId, tagIds: [upperId, lowerId] };
    expect((await posts.create(source, { requestId: upperId })).id).toBe(
      lowerId,
    );
    await posts.create(
      { ...source, authorId: lowerId, tagIds: [lowerId] },
      { requestId: lowerId },
    );
    expect(rpc.mock.calls[0][1]).toMatchObject({
      post_id: lowerId,
      request_id: lowerId,
      editor_id: lowerId,
      tag_ids: [lowerId],
    });
    expect(rpc.mock.calls[0][1].request_hash).toBe(
      rpc.mock.calls[1][1].request_hash,
    );
    await posts.saveEdit(upperId, { title: "Title" }, upperId, [], {
      requestId: upperId,
      expectedVersion: upperVersion,
    });
    await posts.saveEdit(lowerId, { title: "Title" }, lowerId, [], {
      requestId: lowerId,
      expectedVersion: upperVersion.toLowerCase(),
    });
    expect(rpc.mock.calls[2][1]).toMatchObject({
      post_id: lowerId,
      expected_version: upperVersion.toLowerCase(),
    });
    expect(rpc.mock.calls[2][1].request_hash).toBe(
      rpc.mock.calls[3][1].request_hash,
    );
  });

  it("looks up durable receipts with the original input hash and preserves hash mismatch errors", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({
        data: {
          ok: true,
          postId: requestId,
          slug: "saved",
          contentVersion,
          replayed: true,
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { ok: false, code: "REQUEST_ID_REUSED" },
        error: null,
      });
    const posts = new SupabasePostRepository({ rpc } as never);
    const requestHash = "a".repeat(64);
    expect(
      await posts.readWriteReceipt("owner", requestId, requestHash),
    ).toBeNull();
    expect(
      await posts.readWriteReceipt("owner", requestId, requestHash),
    ).toEqual({ id: requestId, slug: "saved", contentVersion, replayed: true });
    await expect(
      posts.readWriteReceipt("owner", requestId, "b".repeat(64)),
    ).rejects.toMatchObject({ code: "REQUEST_ID_REUSED" });
    expect(rpc.mock.calls[0]).toEqual([
      "quietpress_post_write_receipt",
      { editor_id: "owner", request_id: requestId, request_hash: requestHash },
    ]);
  });

  it("uses a validated upstream hash without recomputing mutable resolved input", async () => {
    const { posts, rpc } = repository();
    const requestHash = "b".repeat(64);
    await posts.create(input, { requestId, requestHash });
    expect(rpc.mock.calls[0][1].request_hash).toBe(requestHash);
    await expect(
      posts.create(input, { requestId, requestHash: "bad" }),
    ).rejects.toThrow("Invalid post request hash");
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("uses the creation request UUID as post ID and returns the database receipt", async () => {
    const { posts, rpc } = repository();
    expect(await posts.create(input, { requestId })).toEqual({
      id: requestId,
      slug: "saved-slug",
      contentVersion,
      replayed: true,
    });
    expect(rpc.mock.calls[0]).toMatchObject([
      "quietpress_save_post_v2",
      {
        post_id: requestId,
        request_id: requestId,
        expected_version: null,
        is_new: true,
        tag_ids: ["a", "b"],
      },
    ]);
  });

  it("keeps the hash stable across generated slugs, publication time, input key and tag order", async () => {
    const { posts, rpc } = repository();
    await posts.create(input, { requestId });
    const reordered = Object.fromEntries(
      Object.entries({
        ...input,
        slug: "same-article-2",
        publishedAt: "2026-02-01T00:00:00Z",
        tagIds: ["a", "b"],
      }).reverse(),
    ) as unknown as CreatePostInput;
    await posts.create(reordered, { requestId });
    expect(rpc.mock.calls[0][1].request_hash).toBe(
      rpc.mock.calls[1][1].request_hash,
    );
    await posts.create({ ...input, contentMarkdown: "Changed" }, { requestId });
    expect(rpc.mock.calls[2][1].request_hash).not.toBe(
      rpc.mock.calls[0][1].request_hash,
    );
  });

  it("includes explicit scheduling, retained versus cleared tags, and expected version in the hash", async () => {
    const { posts, rpc } = repository();
    await posts.create(
      { ...input, status: "scheduled", publishedAt: "2099-01-01T00:00:00Z" },
      { requestId },
    );
    await posts.create(
      { ...input, status: "scheduled", publishedAt: "2099-02-01T00:00:00Z" },
      { requestId },
    );
    expect(rpc.mock.calls[0][1].request_hash).not.toBe(
      rpc.mock.calls[1][1].request_hash,
    );
    await posts.saveEdit("post", { title: "Title" }, "owner", null, {
      requestId,
      expectedVersion,
    });
    await posts.saveEdit("post", { title: "Title" }, "owner", [], {
      requestId,
      expectedVersion,
    });
    await posts.saveEdit("post", { title: "Title" }, "owner", [], {
      requestId,
      expectedVersion: contentVersion,
    });
    expect(
      new Set(rpc.mock.calls.slice(2).map((call) => call[1].request_hash)).size,
    ).toBe(3);
  });

  it("refuses updates lacking an explicitly loaded version", async () => {
    const { posts, rpc } = repository();
    await expect(
      posts.saveEdit(
        "post",
        { title: "Title" },
        "owner",
        null,
        undefined as never,
      ),
    ).rejects.toThrow("expectedVersion");
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["POST_CONFLICT", "POST_NOT_FOUND", "REQUEST_ID_REUSED"] as const)(
    "preserves the recoverable %s code",
    async (code) => {
      const posts = new SupabasePostRepository({
        rpc: vi
          .fn()
          .mockResolvedValue({ data: { ok: false, code }, error: null }),
      } as never);
      const error = await posts
        .saveEdit("post", {}, "owner", null, { requestId, expectedVersion })
        .catch((error: unknown) => error);
      expect(error).toBeInstanceOf(PostWriteError);
      expect(error).toMatchObject({ code });
    },
  );
});
