import { verifyMcpMutationContract } from "../helpers/mcp-mutation-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  callMcpTool,
  MCP_TOOLS,
  type McpHandlerContext,
} from "@/lib/mcp/tools";
import { createD1DataClient } from "@/lib/db/d1";
import { openTestD1 } from "../helpers/d1";

vi.mock("@/lib/blog/revalidation", () => ({
  revalidateAllContent: vi.fn(),
  revalidateCommentContent: vi.fn(),
  revalidatePostContent: vi.fn(),
  revalidatePostVisibility: vi.fn(),
  revalidateSettingsContent: vi.fn(),
  revalidateTagContent: vi.fn(),
}));

const owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const requestId = "11111111-1111-4111-8111-111111111111";
const updateRequestId = "22222222-2222-4222-8222-222222222222";
const laterRequestId = "33333333-3333-4333-8333-333333333333";

describe("MCP article version contract", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  let context: McpHandlerContext;
  beforeEach(async () => {
    fixture = await openTestD1();
    await fixture.db.query(
      "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'owner@example.test','hash','2026-01-01')",
      [owner],
    );
    context = {
      blog: {
        supabase: createD1DataClient(fixture.db, "admin", owner),
        userId: owner,
      },
      access: {
        tokenId: "token",
        userId: owner,
        clientId: "client",
        clientName: "fixture",
        scopes: ["posts:read", "posts:write"],
        resource: "https://example.test/api/mcp",
      },
    };
  });
  afterEach(() => fixture.sqlite.close());

  it("commits confirmed MCP operations once under concurrent retries", async () => {
    await verifyMcpMutationContract(fixture.db, owner, "sqlite");
  });
  it("rolls back a failed claim and keeps keys local to each OAuth client", async () => {
    context.access.scopes.push("posts:publish");
    const draft = (await callMcpTool(context, "blog.create_post_draft", {
      title: "Retriable draft",
      content_markdown: "Body",
      request_id: requestId,
    })) as { id: string };
    const args = { id: draft.id, idempotency_key: "shared-key", confirm: true };
    await fixture.db.query(
      "CREATE TRIGGER reject_publish BEFORE UPDATE OF status ON posts BEGIN SELECT RAISE(ABORT,'test rollback'); END",
    );
    await expect(
      callMcpTool(context, "blog.publish_post", args),
    ).rejects.toThrow("Unable to confirm");
    expect(await fixture.db.query("SELECT * FROM mcp_mutations")).toEqual([]);
    await fixture.db.query("DROP TRIGGER reject_publish");
    expect(await callMcpTool(context, "blog.publish_post", args)).toMatchObject(
      { replayed: false },
    );
    context.access.clientId = "another-client";
    expect(await callMcpTool(context, "blog.publish_post", args)).toMatchObject(
      { replayed: false },
    );
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM mcp_mutations"),
    ).toEqual([{ n: 2 }]);
  });
  it("advertises and enforces caller request IDs and loaded versions", async () => {
    const create = MCP_TOOLS.find(
      (tool) => tool.name === "blog.create_post_draft",
    )!;
    const update = MCP_TOOLS.find((tool) => tool.name === "blog.update_post")!;
    expect(create.inputSchema.required).toContain("request_id");
    expect(update.inputSchema.required).toEqual(
      expect.arrayContaining(["id", "request_id", "expected_version"]),
    );
    expect(() => update.parse({ id: requestId, title: "Old client" })).toThrow(
      "Call blog.get_post first",
    );
    await expect(
      callMcpTool(context, create.name, {
        title: "Draft",
        content_markdown: "Body",
      }),
    ).rejects.toThrow("request_id");
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 0 },
    ]);
  });

  it("replays the saved creation and update receipt without extra articles or revisions", async () => {
    const createArgs = {
      request_id: requestId,
      title: "Draft",
      content_markdown: "First",
    };
    const created = (await callMcpTool(
      context,
      "blog.create_post_draft",
      createArgs,
    )) as { id: string; content_version: string };
    const createdAgain = await callMcpTool(
      context,
      "blog.create_post_draft",
      createArgs,
    );
    expect(createdAgain).toMatchObject({ ...created, replayed: true });
    const read = await callMcpTool(context, "blog.get_post", {
      id: created.id,
    });
    expect(read).toMatchObject({
      content_markdown: "First",
      content_version: created.content_version,
    });
    const updateArgs = {
      id: created.id,
      request_id: updateRequestId,
      expected_version: created.content_version,
      content_markdown: "Second",
    };
    const updated = (await callMcpTool(
      context,
      "blog.update_post",
      updateArgs,
    )) as { content_version: string };
    await callMcpTool(context, "blog.update_post", {
      ...updateArgs,
      request_id: laterRequestId,
      expected_version: updated.content_version,
      content_markdown: "Third",
    });
    const replay = await callMcpTool(context, "blog.update_post", updateArgs);
    expect(replay).toMatchObject({ ...updated, replayed: true });
    expect(await fixture.db.query("SELECT count(*) AS n FROM posts")).toEqual([
      { n: 1 },
    ]);
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM post_revisions"),
    ).toEqual([{ n: 3 }]);
    expect(
      await callMcpTool(context, "blog.get_post", { id: created.id }),
    ).toMatchObject({ content_markdown: "Third" });
  });

  it("does not replace an old expected version with the current database version", async () => {
    const created = (await callMcpTool(context, "blog.create_post_draft", {
      request_id: requestId,
      title: "Draft",
      content_markdown: "Body",
    })) as { id: string; content_version: string };
    await callMcpTool(context, "blog.update_post", {
      id: created.id,
      request_id: updateRequestId,
      expected_version: created.content_version,
      title: "Updated",
    });
    await expect(
      callMcpTool(context, "blog.update_post", {
        id: created.id,
        request_id: laterRequestId,
        expected_version: created.content_version,
        title: "Stale client",
      }),
    ).rejects.toMatchObject({ code: "POST_CONFLICT" });
    await expect(
      callMcpTool(context, "blog.create_post_draft", {
        request_id: requestId,
        title: "Different draft",
        content_markdown: "Body",
      }),
    ).rejects.toMatchObject({ code: "REQUEST_ID_REUSED" });
    expect(
      await callMcpTool(context, "blog.get_post", { id: created.id }),
    ).toMatchObject({ title: "Updated" });
  });

  it("normalizes caller UUIDs and replays original tag inputs after referenced tags change", async () => {
    const upperId = "ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF";
    await fixture.db.query(
      "INSERT INTO tags(id,name,slug) VALUES('tag-a','A','a'),('tag-b','B','b')",
    );
    const createArgs = {
      request_id: upperId,
      title: "Tagged draft",
      content_markdown: "Body",
      tag_slugs: ["b", "a", "a"],
    };
    const created = (await callMcpTool(
      context,
      "blog.create_post_draft",
      createArgs,
    )) as { id: string; content_version: string };
    expect(created.id).toBe(upperId.toLowerCase());
    const updateArgs = {
      id: upperId,
      request_id: updateRequestId,
      expected_version: created.content_version.toUpperCase(),
      content_markdown: "Edited",
      tag_slugs: ["b", "a"],
    };
    const updated = (await callMcpTool(
      context,
      "blog.update_post",
      updateArgs,
    )) as { content_version: string };
    await fixture.db.query("UPDATE tags SET slug='renamed' WHERE id='tag-a'");
    await fixture.db.query("DELETE FROM tags WHERE id='tag-b'");
    expect(
      await callMcpTool(context, "blog.create_post_draft", {
        ...createArgs,
        request_id: upperId.toLowerCase(),
        tag_slugs: ["a", "b"],
      }),
    ).toMatchObject({ ...created, replayed: true });
    expect(
      await callMcpTool(context, "blog.update_post", {
        ...updateArgs,
        id: upperId.toLowerCase(),
        expected_version: created.content_version,
        tag_slugs: ["a", "a", "b"],
      }),
    ).toMatchObject({ ...updated, replayed: true });
    await expect(
      callMcpTool(context, "blog.update_post", {
        ...updateArgs,
        tag_slugs: ["a"],
      }),
    ).rejects.toMatchObject({ code: "REQUEST_ID_REUSED" });
    expect(
      await fixture.db.query("SELECT count(*) AS n FROM post_revisions"),
    ).toEqual([{ n: 2 }]);
    expect(
      await callMcpTool(context, "blog.get_post", { id: upperId }),
    ).toMatchObject({ id: upperId.toLowerCase(), content_markdown: "Edited" });
  });
});
