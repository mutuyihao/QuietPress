import { describe, expect, it } from "vitest";
import {
  detectImageMime,
  isSafeRemoteMediaUrl,
  mapWithConcurrency,
  parseMarkdownImageUrls,
  parseMarkdownImageSources,
  remapPackageMediaUrls,
} from "@/lib/migration/utils";

describe("migration utilities", () => {
  it("exposes relative sources for self-contained backups while URL-only callers keep their existing contract", () => {
    const markdown = [
      "![Local](/media/posts/local.png)",
      "![Relative][relative]",
      "",
      "[relative]: ../images/relative.png",
      "",
      '<img src="./cover.png?size=2&amp;fit=cover">',
      "",
      "![Remote](https://cdn.example/remote.png)",
    ].join("\n");
    expect(parseMarkdownImageSources(markdown)).toEqual([
      "/media/posts/local.png",
      "../images/relative.png",
      "./cover.png?size=2&fit=cover",
      "https://cdn.example/remote.png",
    ]);
    expect(parseMarkdownImageUrls(markdown)).toEqual([
      "https://cdn.example/remote.png",
    ]);
  });

  it("rewrites entity-encoded HTML image URLs and reference destinations without cascading replacements", () => {
    const first = "https://source.example/image.png?a=1&b=2";
    const second = "https://source.example/second.png";
    const packageData = {
      settings: null,
      media: [],
      posts: [
        {
          content_markdown:
            '<img alt="Original" src="https://source.example/image.png?a=1&#38;b=2">\n\n![image][asset]\n\n[asset]: https://source.example/second.png',
          cover_image_url: null,
        },
      ],
    };
    const result = remapPackageMediaUrls(packageData as never, {
      [first]: second,
      [second]: "https://target.example/final.png",
    });
    expect(parseMarkdownImageUrls(result.posts[0].content_markdown)).toEqual([
      second,
      "https://target.example/final.png",
    ]);
    expect(result.posts[0].content_markdown).toContain('alt="Original"');
  });

  it("finds reference images, angle destinations and balanced parentheses used by the Markdown renderer", () => {
    const markdown = [
      "![Reference][asset]",
      "",
      '[asset]: https://cdn.example/reference.png "Original image"',
      "![Angle](<https://cdn.example/angle.png>)",
      "![Nested](https://cdn.example/photo(2).png)",
      "- ![In a list](https://cdn.example/list.png)",
      "| Photo |",
      "| --- |",
      "| ![In a table](https://cdn.example/table.png) |",
    ].join("\n");
    expect(parseMarkdownImageUrls(markdown)).toEqual([
      "https://cdn.example/reference.png",
      "https://cdn.example/angle.png",
      "https://cdn.example/photo(2).png",
      "https://cdn.example/list.png",
      "https://cdn.example/table.png",
    ]);
  });

  it("decodes HTML image sources, handles unquoted src, and excludes code examples", () => {
    const markdown = [
      '<img src="https://cdn.example/image.png?a=1&amp;b=2">',
      "<img src=https://cdn.example/unquoted.png>",
      "`![Not an image](https://cdn.example/inline-code.png)`",
      "```md",
      "![Not an image](https://cdn.example/code.png)",
      "```",
      "<!-- <img src=https://cdn.example/comment.png> -->",
    ].join("\n\n");
    expect(parseMarkdownImageUrls(markdown)).toEqual([
      "https://cdn.example/image.png?a=1&b=2",
      "https://cdn.example/unquoted.png",
    ]);
  });

  it("rejects localhost and private network media URLs", () => {
    expect(isSafeRemoteMediaUrl("https://example.com/image.png")).toBe(true);
    expect(isSafeRemoteMediaUrl("http://example.com/image.png")).toBe(true);
    expect(isSafeRemoteMediaUrl("https://localhost/image.png")).toBe(false);
    expect(isSafeRemoteMediaUrl("https://127.0.0.1/image.png")).toBe(false);
    expect(isSafeRemoteMediaUrl("https://10.0.0.1/image.png")).toBe(false);
    expect(isSafeRemoteMediaUrl("https://192.168.1.10/image.png")).toBe(false);
    expect(isSafeRemoteMediaUrl("ftp://example.com/image.png")).toBe(false);
  });

  it("detects supported image magic bytes", () => {
    expect(
      detectImageMime(Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x00, 0x00])),
    ).toBe(null);
    expect(
      detectImageMime(
        Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00,
          0x00,
        ]),
      ),
    ).toBe("image/png");
    expect(detectImageMime(Buffer.from("RIFF0000WEBP0000", "ascii"))).toBe(
      "image/webp",
    );
  });

  it("maps with bounded concurrency while preserving result order", async () => {
    let active = 0;
    let maxActive = 0;

    const result = await mapWithConcurrency(
      [1, 2, 3, 4, 5],
      2,
      async (item) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 1));
        active -= 1;
        return item * 2;
      },
    );

    expect(result).toEqual([2, 4, 6, 8, 10]);
    expect(maxActive).toBeLessThanOrEqual(2);
  });
});
