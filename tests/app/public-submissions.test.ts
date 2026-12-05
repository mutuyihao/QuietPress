import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import {
  POST as submitComment,
  GET as readComments,
} from "@/app/api/comments/route";
import { POST as subscribe } from "@/app/api/newsletter/route";
import { createD1DataClient } from "@/lib/db/d1/client";
import { createPublicDataClient } from "@/lib/db/public";
import { createServiceDataClient } from "@/lib/db/service";
import { openTestD1 } from "../helpers/d1";

vi.mock("@/lib/db/public", () => ({ createPublicDataClient: vi.fn() }));
vi.mock("@/lib/db/service", () => ({ createServiceDataClient: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimitForRequest: vi.fn(async () => ({ allowed: true })),
}));
vi.mock("@/lib/privacy", () => ({
  hashSensitiveValue: () => "private-hash",
  getClientAddress: () => "test",
}));
const postId = "bd503a51-c457-435b-a2c3-ac35e2315ad6";
const origin = "https://test.invalid";
function request(path: string, body: Record<string, unknown>) {
  return new NextRequest(origin + path, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
describe("public submissions", () => {
  let local: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    local = await openTestD1();
    vi.mocked(createPublicDataClient).mockReturnValue(
      createD1DataClient(local.db, "public") as ReturnType<
        typeof createPublicDataClient
      >,
    );
    vi.mocked(createServiceDataClient).mockReturnValue(
      createD1DataClient(local.db, "service") as ReturnType<
        typeof createServiceDataClient
      >,
    );
  });
  afterEach(() => local.sqlite.close());
  it("acknowledges a pending comment and shows only public fields after moderation", async () => {
    await local.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES (?,'Hello','hello','body','published','2026-01-01T00:00:00.000Z')",
      [postId],
    );
    const post = (parentId?: string) =>
      submitComment(
        request("/api/comments", {
          postId,
          content: "Hello",
          authorEmail: "private@test.invalid",
          parentId,
        }),
        undefined,
      );
    const get = async () => {
      const response = await readComments(
        new NextRequest(origin + "/api/comments?postId=" + postId),
        undefined,
      );
      return (await response.json()).data.comments;
    };
    const response = await post();
    expect(response.status).toBe(202);
    expect((await response.json()).data).toEqual({ accepted: true });
    expect(await get()).toEqual([]);
    const [comment] = await local.db.query(
      "UPDATE comments SET status='approved' RETURNING id",
    );
    expect(await get()).toMatchObject([{ content: "Hello", children: [] }]);
    expect(JSON.stringify(await get())).not.toMatch(
      /private|ip_hash|author_email/,
    );
    expect((await post(String(comment.id))).status).toBe(202);
  });
  it("returns the same receipt for new, existing and resubscribed addresses", async () => {
    const post = async () =>
      (
        await subscribe(
          request("/api/newsletter", { email: "  PERSON@Test.invalid  " }),
          undefined,
        )
      ).json();
    expect((await post()).data).toEqual({ accepted: true });
    expect((await post()).data).toEqual({ accepted: true });
    await local.db.query(
      "UPDATE newsletter_subscribers SET status='unsubscribed'",
    );
    expect((await post()).data).toEqual({ accepted: true });
    expect(
      await local.db.query("SELECT email,status FROM newsletter_subscribers"),
    ).toEqual([{ email: "person@test.invalid", status: "active" }]);
  });
});
