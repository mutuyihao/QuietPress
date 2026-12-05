import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1DataClient } from "@/lib/db/d1/client";
import { createBackup, restoreBackup } from "@/lib/backup/archive";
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
