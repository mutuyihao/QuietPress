import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1DataClient } from "@/lib/db/d1/client";
import {
  createBackup,
  validateBackup,
  restoreBackup,
  BackupStorageError,
  BackupValidationError,
} from "@/lib/backup/archive";
import { LocalStorage } from "@/lib/storage/local";
import { parseMarkdownImageSources } from "@/lib/migration/utils";
import { markdownToHtml } from "@/lib/blog-utils";
import { GET as getMedia } from "@/app/media/[...path]/route";
import { openTestD1 } from "../helpers/d1";
import type { StorageProvider } from "@/lib/storage/types";

const png = Buffer.from("89504e470d0a1a0a0000000049454e44ae426082", "hex");
describe("self-contained backups", () => {
  let source: Awaited<ReturnType<typeof openTestD1>>;
  let target: Awaited<ReturnType<typeof openTestD1>>;
  const owner = randomUUID();
  const url = "http://127.0.0.1/media/posts/image.png";
  const uploaded = new Map<string, Buffer>();
  const storage = {
    name: "local",
    validate: () => null,
    getPublicUrl: (path: string) => `https://target.example/media/${path}`,
    readFile: vi.fn(async () => png),
    listFiles: async () => [
      {
        path: "posts/image.png",
        url,
        name: "image.png",
        size: png.length,
        contentType: "image/png",
        lastModified: null,
      },
    ],
    upload: vi.fn(
      async (
        buffer: Buffer,
        filename: string,
        _type: string,
        folder: string,
      ) => {
        const path = `${folder}/${filename}`;
        uploaded.set(path, buffer);
        return { path, url: `https://target.example/media/${path}` };
      },
    ),
    delete: vi.fn(async (path: string) => {
      uploaded.delete(path);
    }),
  };
  const resolve = async () => storage as StorageProvider;
  beforeEach(async () => {
    source = await openTestD1();
    target = await openTestD1();
    uploaded.clear();
    vi.stubEnv(
      "QUIETPRESS_INSTALLATION",
      JSON.stringify({ provider: "sqlite", ipHashSecret: "backup-test" }),
    );
    for (const { db } of [source, target]) {
      await db.query(
        "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'owner@example.test','hash','2026-01-01')",
        [owner],
      );
      await db.query("UPDATE site_settings SET storage_provider='local'");
    }
    await source.db.query(
      "INSERT INTO posts(id,title,slug,content_markdown) VALUES(?,'Backup','backup',?)",
      [randomUUID(), `![picture](${url})`],
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("source is offline");
      }),
    );
  });
  afterEach(() => {
    source.sqlite.close();
    target.sqlite.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
  const sourceClient = () => createD1DataClient(source.db, "admin", owner);
  const targetClient = () => createD1DataClient(target.db, "admin", owner);

  it("round trips one local file through aliases, HTML, escaped Markdown and historical revisions offline", async () => {
    const root = process.env.QUIETPRESS_DATA_DIR!;
    const sourceSite = "http://127.0.0.1",
      targetSite = "https://target.example";
    const store = (siteUrl: string, folder: string) => {
      vi.stubEnv(
        "QUIETPRESS_INSTALLATION",
        JSON.stringify({ provider: "sqlite", ipHashSecret: "test", siteUrl }),
      );
      vi.stubEnv("QUIETPRESS_DATA_DIR", join(root, folder));
      return new LocalStorage();
    };
    const original = store(sourceSite, "source");
    await original.upload(png, "image.png", "image/png", "posts");
    const path = "/media/posts/image.png";
    const untouched = "[link](" + path + ".bak)\n\n~~~\n" + path + "\n~~~";
    const markdown = [
      "![inline](/media/posts/image\\.png)",
      "![reference][ref]",
      "",
      "[ref]: /media/posts/image\\.png#pic",
      "",
      "<img alt='cover' src='" + path + "?v=3&amp;w=4'>",
      "",
      untouched,
    ].join("\n");
    await source.db.query(
      "UPDATE site_settings SET base_url=?,about_content=?",
      [sourceSite, "![about](" + path + "?v=3)"],
    );
    await source.db.query(
      "UPDATE posts SET content_markdown=?,cover_image_url=?",
      [markdown, url],
    );
    await source.db.query(
      "INSERT INTO post_revisions(post_id,title,content_markdown) SELECT id,title,? FROM posts",
      ["![before](" + path + ")"],
    );
    const archive = await createBackup(sourceClient(), async () => original);
    expect(archive.files).toHaveLength(1);
    await original.delete("posts/image.png");
    const destination = store(targetSite, "target");
    await restoreBackup(
      targetClient(),
      owner,
      JSON.parse(JSON.stringify(archive)),
      async () => destination,
    );
    const files = await destination.listFiles();
    expect(files).toHaveLength(1);
    const [file] = files;
    expect(await destination.readFile(file.path, 1024)).toEqual(png);
    const [post] = await target.db.query(
      "SELECT content_markdown,cover_image_url FROM posts",
    );
    expect(post.cover_image_url).toBe(file.url);
    expect(post.content_markdown).toContain(untouched);
    const rendered = await markdownToHtml(String(post.content_markdown));
    const renderedSources = parseMarkdownImageSources(rendered);
    expect(renderedSources).toEqual([
      file.url,
      file.url + "#pic",
      file.url + "?v=3&w=4",
    ]);
    for (const src of renderedSources) {
      const path = new URL(src).pathname.split("/").slice(2);
      const response = await getMedia(new Request(src), {
        params: Promise.resolve({ path }),
      });
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    }
    expect(
      await target.db.query("SELECT about_content FROM site_settings"),
    ).toEqual([{ about_content: "![about](" + file.url + "?v=3)" }]);
    expect(
      await target.db.query("SELECT content_markdown FROM post_revisions"),
    ).toEqual([{ content_markdown: "![before](" + file.url + ")" }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an oversized event log by default and omits its query only with explicit consent", async () => {
    await source.db.query("UPDATE posts SET views_count=98876");
    await source.db.query(
      "WITH RECURSIVE seq(i) AS (VALUES (1) UNION ALL SELECT i+1 FROM seq WHERE i < 50001) INSERT INTO view_events(post_id) SELECT id FROM posts,seq",
    );
    await expect(createBackup(sourceClient(), resolve)).rejects.toThrow(
      /view_events.*50,000/,
    );
    expect(storage.readFile).not.toHaveBeenCalled();
    const batches = vi.spyOn(source.db, "batch");
    const archive = await createBackup(sourceClient(), resolve, {
      omitViewEvents: true,
    });
    const queries = batches.mock.calls.flatMap(([statements]) =>
      statements.map((item) => item.sql),
    );
    expect(queries.some((sql) => sql.includes("FROM posts"))).toBe(true);
    expect(queries.some((sql) => sql.includes("view_events"))).toBe(false);
    expect(archive.data.view_events_omitted).toBe(true);
    expect(archive.data.view_events).toEqual([]);
    expect(archive.data.posts[0].views_count).toBe(98876);
    expect(
      await source.db.query("SELECT count(*) AS total FROM view_events"),
    ).toEqual([{ total: 50001 }]);
    await restoreBackup(targetClient(), owner, archive, resolve);
    expect(await target.db.query("SELECT views_count FROM posts")).toEqual([
      { views_count: 98876 },
    ]);
    expect(
      await target.db.query("SELECT count(*) AS total FROM view_events"),
    ).toEqual([{ total: 0 }]);
  });

  it("preserves unmarked v2 data and binds the omission marker to the content checksum", async () => {
    const full = await createBackup(sourceClient(), resolve);
    const compact = await createBackup(sourceClient(), resolve, {
      omitViewEvents: true,
    });
    expect(full.data).not.toHaveProperty("view_events_omitted");
    expect(compact.data).toEqual({ ...full.data, view_events_omitted: true });
    expect(compact.data_sha256).not.toBe(full.data_sha256);
    expect(validateBackup(full)).toEqual(full);
    expect(validateBackup(compact)).toEqual(compact);
    expect(() => validateBackup({ ...compact, data: full.data })).toThrow(
      "校验",
    );
    expect(() => validateBackup({ ...full, data: compact.data })).toThrow(
      "校验",
    );
    compact.data.view_events.push({
      post_id: full.data.posts[0].id,
      viewed_at: new Date().toISOString(),
    });
    expect(() => validateBackup(compact)).toThrow("格式");
  });

  it("allows an unconfigured D1 text site but refuses missing media and partial storage settings", async () => {
    vi.stubEnv(
      "QUIETPRESS_INSTALLATION",
      JSON.stringify({
        provider: "d1",
        ipHashSecret: "test",
        accountId: "a".repeat(32),
        databaseId: randomUUID(),
        apiToken: "fixture",
      }),
    );
    const unavailable = vi.fn(async () => {
      throw new Error("no provider");
    });
    for (const { db } of [source, target])
      await db.query("UPDATE site_settings SET storage_provider='r2'");
    await expect(
      createBackup(sourceClient(), unavailable),
    ).rejects.toBeInstanceOf(BackupStorageError);
    await source.db.query("UPDATE posts SET content_markdown='plain text'");
    const archive = await createBackup(sourceClient(), unavailable);
    expect(archive.files).toHaveLength(0);
    expect(
      await restoreBackup(targetClient(), owner, archive, unavailable),
    ).toMatchObject({ files: 0, counts: { posts: 1 } });
    vi.stubEnv("S3_BUCKET", "incomplete");
    await expect(
      createBackup(sourceClient(), unavailable),
    ).rejects.toBeInstanceOf(BackupStorageError);
    expect(unavailable).not.toHaveBeenCalled();
  });

  it("aborts a text-only export on a media inventory failure or a failed selection query", async () => {
    await source.db.query("UPDATE posts SET content_markdown='plain text'");
    vi.spyOn(storage, "listFiles").mockRejectedValueOnce(
      new Error("list failed"),
    );
    await expect(createBackup(sourceClient(), resolve)).rejects.toThrow(
      "list failed",
    );
    const client = sourceClient();
    vi.spyOn(client, "from").mockReturnValue({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: { message: "db failed" },
          }),
        }),
      }),
    } as never);
    await expect(createBackup(client, resolve)).rejects.toThrow(
      "无法读取媒体存储设置",
    );
  });

  it("rejects aliases that could substitute a different image before the first upload", async () => {
    const archive = await createBackup(sourceClient(), resolve);
    archive.files[0].aliases = [
      "https://elsewhere.example/media/posts/image.png",
    ];
    await expect(
      restoreBackup(targetClient(), owner, archive, resolve),
    ).rejects.toBeInstanceOf(BackupValidationError);
    expect(uploaded.size).toBe(0);
  });

  it("restores original image bytes with the source URL offline and remaps content", async () => {
    const backup = await createBackup(sourceClient(), resolve);
    expect(backup.files).toHaveLength(1);
    await restoreBackup(targetClient(), owner, backup, resolve);
    expect([...uploaded.values()][0]).toEqual(png);
    const [post] = await target.db.query("SELECT content_markdown FROM posts");
    expect(post.content_markdown).toContain(
      "https://target.example/media/backup/",
    );
    expect(post.content_markdown).not.toContain("127.0.0.1");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects modified media before creating any files or rows", async () => {
    const backup = await createBackup(sourceClient(), resolve);
    backup.files[0].data = Buffer.from("corrupted").toString("base64");
    await expect(
      restoreBackup(targetClient(), owner, backup, resolve),
    ).rejects.toThrow();
    expect(uploaded.size).toBe(0);
    expect(await target.db.query("SELECT id FROM posts")).toEqual([]);
  });
  it("rejects changed article content using the manifest checksum", async () => {
    const backup = await createBackup(sourceClient(), resolve);
    backup.data.posts[0].content_markdown = "Changed after export";
    await expect(
      restoreBackup(targetClient(), owner, backup, resolve),
    ).rejects.toThrow();
    expect(uploaded.size).toBe(0);
  });
  it("removes newly uploaded files when the atomic database restore fails", async () => {
    const backup = await createBackup(sourceClient(), resolve);
    const client = targetClient();
    const original = client.rpc.bind(client);
    vi.spyOn(client, "rpc").mockImplementation(((
      name: string,
      args: Record<string, unknown>,
    ) =>
      name === "quietpress_restore_backup"
        ? Promise.resolve({
            data: null,
            error: { message: "write failure", code: "23503" },
          })
        : original(name, args)) as typeof client.rpc);
    await expect(
      restoreBackup(client, owner, backup, resolve),
    ).rejects.toThrow();
    expect(storage.delete).toHaveBeenCalled();
    expect(uploaded.size).toBe(0);
    expect(await target.db.query("SELECT id FROM posts")).toEqual([]);
  });
  it("rejects an oversized text-only archive before offering a download", async () => {
    await source.db.query("UPDATE posts SET content_markdown=?", [
      "a".repeat(64 * 1024 * 1024),
    ]);
    vi.spyOn(storage, "listFiles").mockResolvedValueOnce([]);
    await expect(
      createBackup(sourceClient(), resolve).then(() => undefined),
    ).rejects.toThrow("64 MiB");
  });
  it("retains uploaded images when the database committed but its response was lost", async () => {
    const backup = await createBackup(sourceClient(), resolve);
    const client = targetClient();
    const original = client.rpc.bind(client);
    vi.spyOn(client, "rpc").mockImplementation((async (
      name: string,
      args: Record<string, unknown>,
    ) => {
      const result = await original(name, args);
      return name === "quietpress_restore_backup"
        ? {
            data: null,
            error: { message: "connection lost", code: "NETWORK_ERROR" },
          }
        : result;
    }) as unknown as typeof client.rpc);
    await expect(
      restoreBackup(client, owner, backup, resolve),
    ).rejects.toThrow();
    expect(await target.db.query("SELECT slug FROM posts")).toEqual([
      { slug: "backup" },
    ]);
    expect(uploaded.size).toBe(1);
  });
  it("captures relative image sources without accessing the original site", async () => {
    await source.db.query(
      "UPDATE site_settings SET base_url='http://127.0.0.1'",
    );
    await source.db.query(
      "UPDATE posts SET content_markdown='![local](/media/posts/image.png)'",
    );
    const backup = await createBackup(sourceClient(), resolve);
    expect(
      backup.files.some((file) => file.url === "/media/posts/image.png"),
    ).toBe(true);
    await restoreBackup(targetClient(), owner, backup, resolve);
    const [post] = await target.db.query("SELECT content_markdown FROM posts");
    expect(post.content_markdown).toContain(
      "https://target.example/media/backup/",
    );
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects a row too large for D1 before uploading any media", async () => {
    await source.db.query("UPDATE posts SET content_markdown=?", [
      "a".repeat(2_000_001),
    ]);
    const backup = await createBackup(sourceClient(), resolve);
    vi.stubEnv(
      "QUIETPRESS_INSTALLATION",
      JSON.stringify({
        provider: "d1",
        ipHashSecret: "backup-test",
        accountId: "a".repeat(32),
        databaseId: randomUUID(),
        apiToken: "fixture-only",
      }),
    );
    await expect(
      restoreBackup(targetClient(), owner, backup, resolve).then(
        () => undefined,
      ),
    ).rejects.toThrow("D1");
    expect(uploaded.size).toBe(0);
  });
});
