import { describe, expect, it } from "vitest";
import { getPostCacheTag } from "@/lib/blog/cache-tags";

describe("post cache tags", () => {
  it("keeps simple slugs readable", () => {
    expect(getPostCacheTag("hello-world")).toBe("post:hello-world");
  });

  it("hashes slugs containing punctuation or non-ascii characters", () => {
    const slug = "hello\uFF0Cworld";
    const tag = getPostCacheTag(slug);

    expect(tag).toMatch(/^post:[a-f0-9]{64}$/);
    expect(tag).not.toContain("\uFF0C");
  });

  it.each([
    ["中文文章", "%E4%B8%AD%E6%96%87%E6%96%87%E7%AB%A0"],
    ["中文文章", "%e4%b8%ad%e6%96%87%e6%96%87%e7%ab%a0"],
    ["hello world", "hello-world"],
    ["hello%20world", "hello-world"],
    ["%68ello-world", "hello-world"],
    ["literal%zz", "literal%25zz"],
  ])(
    "shares an invalidation tag for equivalent route values %s and %s",
    (stored, route) => {
      expect(getPostCacheTag(stored)).toBe(getPostCacheTag(route));
    },
  );

  it("keeps tags bounded for long encoded Unicode slugs", () => {
    const slug = "文章".repeat(300);
    expect(getPostCacheTag(slug)).toBe(
      getPostCacheTag(encodeURIComponent(slug)),
    );
    expect(getPostCacheTag(slug).length).toBeLessThanOrEqual(256);
  });
});
