import { mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { getImageProps } from "next/image";
import { coverImageSource, isSupportedCover } from "@/lib/storage/media-url";
import { GET } from "@/app/media/[...path]/route";
import { getStorageProvider } from "@/lib/storage/factory";
import { getAllStorageProviderEnvironmentStatuses } from "@/lib/storage/config";

describe("self-hosted SQLite media", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "quietpress-media-"));
    vi.stubEnv("QUIETPRESS_DATA_DIR", directory);
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("QUIETPRESS_CONFIG_STORE", "");
    vi.stubEnv(
      "QUIETPRESS_INSTALLATION",
      JSON.stringify({
        provider: "sqlite",
        siteUrl: "https://example.test",
        ipHashSecret: "test",
      }),
    );
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  });

  it("allows optimized local and configured cover URLs only", () => {
    vi.stubEnv(
      "QUIETPRESS_IMAGE_ORIGINS",
      "https://cdn.example.test,http://assets.test:8080",
    );
    const site = "https://site.test";
    expect(isSupportedCover(site + "/media/x.png", site)).toBe(true);
    expect(isSupportedCover("https://cdn.example.test/cover.jpg", site)).toBe(
      true,
    );
    expect(isSupportedCover("http://assets.test:8080/cover.jpg", site)).toBe(
      true,
    );
    expect(
      isSupportedCover("https://project.supabase.co/cover.jpg", site),
    ).toBe(true);
    for (const url of [
      "https://example.com/image.jpg",
      "https://other.test/media/x.png",
      "https://project.supabase.co.example.test/x",
      "https://cdn.example.test:88/x.png",
      "https://name:password@cdn.example.test/x.png",
    ])
      expect(isSupportedCover(url, site)).toBe(false);
  });

  it("stores and serves images, reports usage, preserves existing files and removes deleted images", async () => {
    const storage = await getStorageProvider("local");
    expect(
      getAllStorageProviderEnvironmentStatuses().find(
        (s) => s.provider === "local",
      )?.configured,
    ).toBe(true);
    expect(await storage.listFiles!()).toEqual([]);
    const image = await sharp({
      create: { width: 32, height: 18, channels: 3, background: "#0284c7" },
    })
      .png()
      .toBuffer();
    const uploaded = await storage.upload(image, "图片.png", "image/png");
    expect(uploaded.url).toBe(
      "https://example.test/media/posts/%E5%9B%BE%E7%89%87.png",
    );
    expect(await storage.getUsage!()).toMatchObject({
      usedBytes: image.length,
      objectCount: 1,
    });
    expect((await storage.listFiles!())[0].path).toBe("posts/图片.png");
    expect(await storage.readFile!(uploaded.path, image.length)).toEqual(image);
    await expect(
      storage.readFile!(uploaded.path, image.length - 1),
    ).rejects.toThrow(/限额/);
    await expect(
      storage.upload(image, "图片.png", "image/png"),
    ).rejects.toThrow();
    const read = () =>
      GET(new Request(uploaded.url), {
        params: Promise.resolve({ path: ["posts", "图片.png"] }),
      });
    const response = await read();
    expect(response.headers.get("content-type")).toBe("image/png");
    const body = Buffer.from(await response.arrayBuffer());
    expect(body).toEqual(image);
    expect((await sharp(body).metadata()).format).toBe("png");
    const site = "https://example.test";
    const { props } = getImageProps({
      src: coverImageSource(uploaded.url, site),
      alt: "封面",
      width: 32,
      height: 18,
    });
    const optimized = new URL(props.src, site);
    expect(optimized.pathname).toBe("/_next/image");
    expect(optimized.searchParams.get("url")).toBe(
      new URL(uploaded.url).pathname,
    );
    expect(
      coverImageSource("https://other.example/media/posts/a.png", site),
    ).toBe("https://other.example/media/posts/a.png");
    await storage.delete(uploaded.path);
    expect((await read()).status).toBe(404);
  });

  it("browses a local media directory in bounded pages without losing files", async () => {
    const storage = await getStorageProvider("local");
    for (let index = 0; index < 7; index++)
      await storage.upload(Buffer.alloc(12), `${index}.png`, "image/png");
    const paths: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const result = await storage.listFilesPage!({
        limit: 2,
        cursor,
        kind: "image",
      });
      expect(result.files.length).toBeLessThanOrEqual(2);
      paths.push(...result.files.map((file) => file.path));
      if (!result.nextCursor) break;
      cursor = result.nextCursor;
    }
    expect(paths).toEqual(
      Array.from({ length: 7 }, (_, index) => `posts/${index}.png`),
    );
    await expect(
      storage.listFilesPage!({ limit: 2, cursor: "malformed" }),
    ).rejects.toThrow(/分页/);
  });

  it("rejects invalid segments and directories outside the dedicated media tree", async () => {
    const storage = await getStorageProvider("local");
    await storage.upload(Buffer.alloc(12), "a.png", "image/png");
    await symlink(tmpdir(), join(directory, "media", "linked-dir"));
    await expect(
      storage.upload(Buffer.alloc(12), "a.png", "image/png", "linked-dir"),
    ).rejects.toThrow();
    await expect(storage.delete("../a.png")).rejects.toThrow();
    expect((await storage.listFiles!()).map((f) => f.path)).toEqual([
      "posts/a.png",
    ]);
  });
});
