import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/publish-scheduled/route";
import { createServiceDataClient } from "@/lib/db/service";
import { revalidatePostContent } from "@/lib/blog/revalidation";

vi.mock("@/lib/db/service", () => ({ createServiceDataClient: vi.fn() }));
vi.mock("@/lib/blog/revalidation", () => ({ revalidatePostContent: vi.fn() }));
vi.mock("@/lib/audit-log", () => ({ logAdminAction: vi.fn() }));

function publishScheduled(authorization?: string) {
  return GET(
    new Request("https://quietpress.test/api/cron/publish-scheduled", {
      headers: authorization ? { authorization } : {},
    }),
    undefined,
  );
}

describe("scheduled publication", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it.each([
    [undefined, "Bearer test-secret"],
    ["test-secret", undefined],
    ["test-secret", "Bearer wrong"],
  ])(
    "rejects a missing secret or invalid bearer token",
    async (secret, authorization) => {
      vi.stubEnv("CRON_SECRET", secret);
      expect((await publishScheduled(authorization)).status).toBe(401);
      expect(createServiceDataClient).not.toHaveBeenCalled();
    },
  );

  it("publishes only due scheduled rows in one update and keeps the scheduled time", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    const posts = [{ id: "post-id", title: "Due", slug: "due" }];
    const select = vi.fn().mockResolvedValue({ data: posts, error: null });
    const lte = vi.fn(() => ({ select }));
    const eq = vi.fn(() => ({ lte }));
    const update = vi.fn(() => ({ eq }));
    const from = vi.fn(() => ({ update }));
    vi.mocked(createServiceDataClient).mockReturnValue({ from } as never);

    const response = await publishScheduled("bearer test-secret");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { published: 1, posts },
    });
    expect(update).toHaveBeenCalledWith({ status: "published" });
    expect(eq).toHaveBeenCalledWith("status", "scheduled");
    expect(lte).toHaveBeenCalledWith("published_at", expect.any(String));
    expect(revalidatePostContent).toHaveBeenCalledWith("due");
  });
});
