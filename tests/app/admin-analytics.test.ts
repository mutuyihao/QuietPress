import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/admin/analytics/route";
import { createD1DataClient } from "@/lib/db/d1/client";
import { openTestD1 } from "../helpers/d1";

const session = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin-auth", () => ({ getAdminSession: session }));
vi.mock("@/lib/admin-rate-limit", () => ({
  enforceAdminRateLimit: () => null,
}));

describe("admin daily view API", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    fixture = await openTestD1();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-03T00:00:00Z"));
    session.mockResolvedValue({
      user: { id: "admin" },
      supabase: createD1DataClient(fixture.db, "admin"),
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    fixture.sqlite.close();
  });
  const read = (days: number) =>
    GET(
      new NextRequest("https://site.test/api/admin/analytics?days=" + days),
      undefined,
    );
  it.each([1, 7, 14, 30])(
    "returns exactly %i calendar dates including today and zeroes",
    async (days) => {
      const start = new Date(Date.UTC(2026, 0, 4 - days));
      await fixture.db.query(
        "INSERT INTO posts(id,title,slug,content_markdown) VALUES('id','Title','slug','text')",
      );
      await fixture.db.query(
        "INSERT INTO view_events(post_id,viewed_at) VALUES('id',?),('id',?),('id',?)",
        [
          new Date(start.getTime() - 1).toISOString(),
          start.toISOString(),
          "2026-01-03T00:00:00.000Z",
        ],
      );
      const result = await (await read(days)).json();
      expect(result.data.dailyViews).toHaveLength(days);
      expect(result.data.dailyViews[0]).toEqual({
        view_date: start.toISOString().slice(0, 10),
        count: days === 1 ? 2 : 1,
      });
      expect(result.data.dailyViews.at(-1)).toEqual({
        view_date: "2026-01-03",
        count: days === 1 ? 2 : 1,
      });
      expect(
        result.data.dailyViews
          .slice(1, -1)
          .every((row: { count: number }) => row.count === 0),
      ).toBe(true);
      expect(result.data.topPosts[0].view_count).toBe(2);
    },
  );
  it("does not report missing fields as zero views", async () => {
    session.mockResolvedValue({
      user: { id: "admin" },
      supabase: {
        rpc: async () => ({
          data: [{ view_date: "2026-01-03", view_count: 8 }],
        }),
      },
    });
    expect((await read(7)).status).toBe(500);
  });
});
