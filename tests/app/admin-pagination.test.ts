import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GET as getComments } from "@/app/api/admin/comments/route";
import { GET as getMedia } from "@/app/api/admin/media/route";
import { createD1DataClient } from "@/lib/db/d1/client";
import { openTestD1 } from "../helpers/d1";

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  storage: vi.fn(),
  dashboard: vi.fn(),
}));
vi.mock("@/lib/admin-auth", () => ({ getAdminSession: mocks.session }));
vi.mock("@/lib/admin-rate-limit", () => ({
  enforceAdminRateLimit: async () => null,
}));
vi.mock("@/lib/storage/active", () => ({ getActiveStorage: mocks.storage }));
vi.mock("@/lib/storage/dashboard", () => ({
  getStorageDashboard: mocks.dashboard,
}));

afterEach(() => vi.clearAllMocks());

describe("admin collection pagination", () => {
  it("makes comments beyond the first 100 reachable with a stable order and a status total", async () => {
    const { db, sqlite } = await openTestD1();
    try {
      const postId = randomUUID();
      await db.query(
        "INSERT INTO posts(id,title,slug,content_markdown) VALUES (?,'Post','post','Body')",
        [postId],
      );
      const ids = Array.from({ length: 106 }, () => randomUUID());
      await db.batch(
        ids.map((id, index) => ({
          sql: "INSERT INTO comments(id,post_id,author_name,content,status,created_at) VALUES (?,?,'Reader','Comment',?,'2026-12-04T00:00:00.000Z')",
          params: [id, postId, index < 105 ? "pending" : "approved"],
        })),
      );
      mocks.session.mockResolvedValue({
        user: { id: randomUUID() },
        supabase: createD1DataClient(db, "admin"),
      });
      const read = async (page: number) => {
        const response = await getComments(
          new NextRequest(
            `https://example.test/api/admin/comments?status=pending&page=${page}&pageSize=25`,
          ),
          undefined,
        );
        expect(response.status).toBe(200);
        return (await response.json()).data;
      };
      const first = await read(1);
      const last = await read(5);
      expect(first).toMatchObject({ page: 1, pageSize: 25, total: 105 });
      expect(first.comments).toHaveLength(25);
      expect(last.comments).toHaveLength(5);
      expect(
        last.comments.map((comment: { id: string }) => comment.id),
      ).toEqual(ids.slice(0, 105).sort().reverse().slice(100));
    } finally {
      sqlite.close();
    }
  });

  it("rejects invalid comment pagination instead of silently reading the first page", async () => {
    mocks.session.mockResolvedValue({ user: { id: "owner" } });
    for (const params of ["page=0", "page=1.5", "pageSize=1000"]) {
      const response = await getComments(
        new NextRequest(`https://example.test/api/admin/comments?${params}`),
        undefined,
      );
      expect(response.status).toBe(400);
    }
  });

  it("reads one media page without scanning the library or calculating usage", async () => {
    const listFiles = vi.fn(() => {
      throw new Error("Full bucket scan");
    });
    const listFilesPage = vi
      .fn()
      .mockResolvedValue({ files: [], nextCursor: "next-page" });
    mocks.session.mockResolvedValue({ user: { id: "owner" }, supabase: {} });
    mocks.storage.mockResolvedValue({
      providerName: "r2",
      provider: { listFiles, listFilesPage },
      settings: {},
    });
    const response = await getMedia(
      new NextRequest(
        "https://example.test/api/admin/media?kind=image&limit=24&cursor=previous-page&q=cover",
      ),
      undefined,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).data).toMatchObject({
      files: [],
      nextCursor: "next-page",
    });
    expect(listFilesPage).toHaveBeenCalledWith({
      limit: 24,
      cursor: "previous-page",
      query: "cover",
      kind: "image",
    });
    expect(listFiles).not.toHaveBeenCalled();
    expect(mocks.dashboard).not.toHaveBeenCalled();
  });

  it("loads usage separately without fetching any file page", async () => {
    const listFilesPage = vi.fn();
    const listFiles = vi.fn();
    mocks.session.mockResolvedValue({ user: { id: "owner" }, supabase: {} });
    mocks.storage.mockResolvedValue({
      providerName: "r2",
      provider: { listFilesPage, listFiles },
      settings: {},
    });
    mocks.dashboard.mockResolvedValue({ usedBytes: 1024, objectCount: 2 });
    const response = await getMedia(
      new NextRequest("https://example.test/api/admin/media?usage=1"),
      undefined,
    );
    expect(response.status).toBe(200);
    expect((await response.json()).data.usage.usedBytes).toBe(1024);
    expect(listFilesPage).not.toHaveBeenCalled();
    expect(listFiles).not.toHaveBeenCalled();
  });
});
