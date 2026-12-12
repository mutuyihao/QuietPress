import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/admin/revisions/route";
import { createD1DataClient } from "@/lib/db/d1/client";
import { compareRevisionText } from "@/lib/revision-preview";
import { openTestD1 } from "../helpers/d1";

const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({ getAdminSession: session }));
vi.mock("@/lib/admin-rate-limit", () => ({
  enforceAdminRateLimit: () => null,
}));
vi.mock("@/lib/audit-log", () => ({ logAdminAction: vi.fn() }));
vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}));

describe("restore revision as an independent draft", () => {
  const owner = randomUUID(),
    postId = randomUUID(),
    revisionId = randomUUID(),
    requestId = randomUUID();
  const endpoint = "https://qp.test/api/admin/revisions";
  const original = "中文👋\n日本語\n".repeat(1000);
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    fixture = await openTestD1();
    await fixture.db.query(
      "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'admin@example.test','fixture','2026-01-01')",
      [owner],
    );
    await fixture.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES(?,'Current','current','Current content','published','2026-01-02')",
      [postId],
    );
    await fixture.db.query(
      "INSERT INTO post_revisions(id,post_id,title,excerpt,content_markdown) VALUES(?,?,'以前の投稿','旧摘要',?)",
      [revisionId, postId, original],
    );
    session.mockResolvedValue({
      user: { id: owner },
      supabase: createD1DataClient(fixture.db, "admin", owner),
    });
  });
  afterEach(() => fixture.sqlite.close());
  const get = (params: string) =>
    GET(new NextRequest(endpoint + params), undefined);
  const copy = (
    fields: Record<string, unknown> = {},
    origin = "https://qp.test",
  ) =>
    POST(
      new NextRequest(endpoint, {
        method: "POST",
        headers: { origin, "Content-Type": "application/json" },
        body: JSON.stringify({ postId, revisionId, requestId, ...fields }),
      }),
      undefined,
    );

  it("only returns the selected revision's body and checks ownership", async () => {
    const list = await get("?postId=" + postId + "&view=list");
    expect(list.headers.get("cache-control")).toContain("no-store");
    const result = await list.json();
    expect(result.data.revisions).toHaveLength(1);
    expect(Object.keys(result.data.revisions[0]).sort()).toEqual([
      "created_at",
      "id",
      "title",
    ]);
    const detail = await get("?postId=" + postId + "&revisionId=" + revisionId);
    expect((await detail.json()).data.revision.content_markdown).toBe(original);
    expect(
      (await get("?postId=" + randomUUID() + "&revisionId=" + revisionId))
        .status,
    ).toBe(404);
    expect((await copy({ postId: randomUUID() })).status).toBe(404);
    expect((await copy({ requestId: null })).status).toBe(400);
    expect((await copy({}, "https://other.test")).status).toBe(403);
    session.mockResolvedValueOnce(null);
    expect((await copy()).status).toBe(401);
    expect(await fixture.db.query("SELECT id FROM posts")).toEqual([
      { id: postId },
    ]);
  });

  it("uses only saved fields, replays concurrent copies and survives source trimming", async () => {
    const submitted = {
      status: "published",
      title: "unsaved",
      content_markdown: "untrusted",
      excerpt: "wrong",
    };
    const responses = await Promise.all([copy(submitted), copy(submitted)]);
    const results = await Promise.all(
      responses.map((response) => response.json()),
    );
    expect(results.map((result) => result.data.replayed).sort()).toEqual([
      false,
      true,
    ]);
    for (const result of results) expect(result.data.postId).toBe(requestId);
    expect(
      await fixture.db.query(
        "SELECT title,content_markdown,excerpt,status,published_at FROM posts WHERE id=?",
        [requestId],
      ),
    ).toEqual([
      {
        title: "以前の投稿",
        content_markdown: original,
        excerpt: "旧摘要",
        status: "draft",
        published_at: null,
      },
    ]);
    expect(
      await fixture.db.query(
        "SELECT title,content_markdown,status FROM posts WHERE id=?",
        [postId],
      ),
    ).toEqual([
      {
        title: "Current",
        content_markdown: "Current content",
        status: "published",
      },
    ]);
    expect(
      await fixture.db.query(
        "SELECT count(*) AS n FROM post_revisions WHERE post_id=?",
        [requestId],
      ),
    ).toEqual([{ n: 1 }]);
    expect((await copy({ revisionId: randomUUID() })).status).toBe(409);
    await fixture.db.query("DELETE FROM post_revisions WHERE post_id=?", [
      postId,
    ]);
    expect((await (await copy()).json()).data).toEqual({
      postId: requestId,
      replayed: true,
    });
    await fixture.db.query("DELETE FROM posts WHERE id=?", [requestId]);
    expect((await copy()).status).toBe(409);
    expect(await fixture.db.query("SELECT id FROM posts")).toEqual([
      { id: postId },
    ]);
  });
});

it("compares long multilingual texts without splitting a surrogate pair or rendering a full document", () => {
  const prefix = "甲🍃\n".repeat(10000);
  const diff = compareRevisionText(
    prefix + "🍊" + "🙂".repeat(10000),
    prefix + "🌻" + "😉".repeat(10000),
  );
  expect(diff).toMatchObject({ changed: true, line: 10001, truncated: true });
  expect(diff.previous).toContain("🍊");
  expect(diff.current).toContain("🌻");
  for (const passage of [diff.current, diff.previous]) {
    expect(passage.length).toBeLessThan(1210);
    expect(Buffer.from(passage).toString()).toBe(passage);
  }
  expect(compareRevisionText("same", "same")).toMatchObject({
    changed: false,
    truncated: false,
  });
  expect(compareRevisionText("short", "shorter").current).toBe("shorter");
});
