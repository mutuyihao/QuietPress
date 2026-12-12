import { describe, expect, it } from "vitest";
import {
  createMediaUrlRemapper,
  detectImageMime,
  isSafeRemoteMediaUrl,
  mapWithConcurrency,
  parseMarkdownImageUrls,
  parseMarkdownImageSources,
  remapPackageMediaUrls,
} from "@/lib/migration/utils";

describe("migration utilities", () => {
  it("edits only image source spans and preserves code, unrelated links, spacing and CRLF", () => {
    const path = "/media/img.png";
    const to = "https://target.example/restored.png";
    const remap = createMediaUrlRemapper(new Map([[path, to]]));
    const untouched = [
      "plain " + path + " [link](" + path + ".bak)",
      "`![inline](" + path + ")`",
      "<!-- <img src=" + path + "> -->",
      "~~~md\r\n![](" + path + ")\r\n<img src=" + path + ">\r\n~~~",
    ].join("\r\n\r\n");
    const images = (source: string) =>
      [
        "> ![nested [text]](<" + source + '> "image title")',
        "<IMG class='example' SRC = '" + source + "' alt='" + path + "'>",
        untouched,
      ].join("\r\n\r\n");
    expect(remap(images(path))).toBe(images(to));
  });

  it("splits shared definitions and rewrites escaped, collapsed and shortcut image references", () => {
    const path = "/media/img.png";
    const to = "https://target.example/restored.png";
    const remap = createMediaUrlRemapper(new Map([[path, to]]));
    const original = [
      "![cap][shared] [ordinary][SHARED]",
      "![short] ![short][]",
      "",
      '[shared]: /media/img.png "title"',
      "[short]: /media/img\\.png",
    ];
    expect(remap(original.join("\n"))).toBe(
      [
        "![cap](<" + to + '> "title") [ordinary][SHARED]',
        original[1],
        "",
        original[3],
        "[short]: " + to,
      ].join("\n"),
    );
  });

  it("changes the about page image, but leaves plain URL prefixes and covers alone", () => {
    const original = "https://source.example/media.png";
    const target = "https://target.example/media.png";
    const source = {
      settings: {
        about_content: "![about](" + original + ")",
        default_og_image_url: original,
      },
      posts: [
        { content_markdown: original, cover_image_url: original + ".bak" },
      ],
      media: [],
    };
    const result = remapPackageMediaUrls(source as never, {
      [original]: target,
    });
    expect(result.settings).toEqual({
      about_content: "![about](" + target + ")",
      default_og_image_url: target,
    });
    expect(result.posts).toEqual(source.posts);
  });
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
