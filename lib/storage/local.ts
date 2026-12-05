import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, mkdir, open, readdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { getDefaultSiteUrl } from "@/lib/env";
import { installationDirectory } from "@/lib/install/config";
import type {
  StorageProvider,
  StoredFile,
  UploadValidationOptions,
  StoragePageOptions,
  StorageFilePage,
} from "./types";
import { readDirectoryPage, type DirectoryEntry } from "./pagination";
import { readLimitedStream, validateReadLimit } from "./read-limited";
import { invalidateStorageUsage } from "./usage-cache";

const mimeByExtension: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
};

function safeSegments(path: string) {
  const parts = path.split("/");
  if (
    parts.length > 12 ||
    parts.some((part) => !/^[\p{L}\p{N}_-][\p{L}\p{N}_.-]{0,159}$/u.test(part))
  ) {
    throw new Error("无效的媒体路径。");
  }
  return parts;
}

function mimeFor(path: string) {
  const extension = path.split(".").at(-1)?.toLowerCase();
  return extension && Object.hasOwn(mimeByExtension, extension)
    ? mimeByExtension[extension]
    : null;
}

function notFound(error: unknown) {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export class LocalStorage implements StorageProvider {
  readonly name = "local";
  // Media is created after deployment on the persistent volume. Next must not trace it into the build.
  private readonly root = join(
    /* turbopackIgnore: true */ installationDirectory(),
    "media",
  );
  private readonly siteUrl = getDefaultSiteUrl();
  readonly usageCacheKey = "local:" + this.root;

  private async directory(parts: string[], create: boolean) {
    if (create)
      await mkdir(installationDirectory(), { recursive: true, mode: 0o700 });
    let path = this.root;
    for (const part of ["", ...parts]) {
      if (part) path = join(/* turbopackIgnore: true */ path, part);
      if (create) {
        try {
          await mkdir(path, { mode: 0o700 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
      // lstat deliberately rejects links to directories outside the media tree.
      if (!(await lstat(/* turbopackIgnore: true */ path)).isDirectory())
        throw new Error("无效的媒体目录。");
    }
    return path;
  }

  validate(
    file: { type: string; size: number },
    options?: UploadValidationOptions,
  ) {
    const allowed = options?.allowedMimeTypes ?? Object.values(mimeByExtension);
    if (!allowed.includes(file.type)) return "不支持此图片格式。";
    return file.size > (options?.maxSizeBytes ?? 10 * 1024 * 1024)
      ? "图片超过大小限制。"
      : null;
  }

  getPublicUrl(path: string) {
    return (
      this.siteUrl +
      "/media/" +
      safeSegments(path).map(encodeURIComponent).join("/")
    );
  }

  async upload(
    file: Buffer,
    filename: string,
    contentType: string,
    folder = "posts",
  ) {
    if (
      safeSegments(filename).length !== 1 ||
      !mimeFor(filename) ||
      mimeFor(filename) !== contentType
    )
      throw new Error("无效的媒体文件。");
    const path = folder + "/" + filename;
    const url = this.getPublicUrl(path);
    const dir = await this.directory(safeSegments(folder), true);
    const temp = join(/* turbopackIgnore: true */ dir, "." + randomUUID());
    const handle = await open(/* turbopackIgnore: true */ temp, "wx", 0o600);
    try {
      await handle.writeFile(file);
      await link(temp, join(/* turbopackIgnore: true */ dir, filename));
    } finally {
      try {
        await handle.close();
      } finally {
        await unlink(temp);
      }
    }
    invalidateStorageUsage(this);
    return { path, url };
  }

  async read(path: string, maxBytes?: number) {
    if (maxBytes !== undefined) validateReadLimit(maxBytes);
    const parts = safeSegments(path);
    const filename = parts.pop()!;
    const contentType = mimeFor(filename);
    if (!contentType) throw new Error("无效的媒体格式。");
    const dir = await this.directory(parts, false);
    const handle = await open(
      /* turbopackIgnore: true */ join(
        /* turbopackIgnore: true */ dir,
        filename,
      ),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (!stat.isFile()) throw new Error("无效的媒体文件。");
      if (maxBytes !== undefined && stat.size > maxBytes)
        throw new Error("文件超过读取大小限额。");
      const bytes =
        maxBytes === undefined
          ? await handle.readFile()
          : await readLimitedStream(
              handle.createReadStream({ autoClose: false }),
              maxBytes,
            );
      return { bytes, contentType };
    } finally {
      await handle.close();
    }
  }

  async readFile(path: string, maxBytes: number): Promise<Buffer> {
    return (await this.read(path, maxBytes)).bytes;
  }

  async delete(path: string) {
    const parts = safeSegments(path);
    const filename = parts.pop()!;
    if (!mimeFor(filename)) throw new Error("无效的媒体格式。");
    try {
      const dir = await this.directory(parts, false);
      const file = join(/* turbopackIgnore: true */ dir, filename);
      if (!(await lstat(/* turbopackIgnore: true */ file)).isFile())
        throw new Error("无效的媒体文件。");
      await unlink(file);
    } catch (error) {
      if (!notFound(error)) throw error;
    }
    invalidateStorageUsage(this);
  }

  async listFilesPage(options: StoragePageOptions): Promise<StorageFilePage> {
    return readDirectoryPage(
      this.usageCacheKey,
      options,
      async (prefix, offset, limit) => {
        const parts = prefix ? safeSegments(prefix) : [];
        let dir: string;
        try {
          dir = await this.directory(parts, false);
        } catch (error) {
          if (notFound(error)) return [];
          throw error;
        }
        const entries = (
          await readdir(/* turbopackIgnore: true */ dir, {
            withFileTypes: true,
          })
        )
          .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .slice(offset, offset + limit);
        return Promise.all(
          entries.map(async (entry): Promise<DirectoryEntry> => {
            const path = [...parts, entry.name].join("/");
            try {
              safeSegments(path);
            } catch {
              return { skip: true };
            }
            if (entry.isDirectory()) return { directory: path };
            const contentType = mimeFor(entry.name);
            if (!entry.isFile() || !contentType) return { skip: true };
            try {
              const stat = await lstat(
                /* turbopackIgnore: true */ join(
                  /* turbopackIgnore: true */ dir,
                  entry.name,
                ),
              );
              if (!stat.isFile()) return { skip: true };
              return {
                path,
                url: this.getPublicUrl(path),
                name: entry.name,
                size: stat.size,
                contentType,
                lastModified: stat.mtime.toISOString(),
              };
            } catch (error) {
              if (notFound(error)) return { skip: true };
              throw error;
            }
          }),
        );
      },
    );
  }

  async listFiles(): Promise<StoredFile[]> {
    const files: StoredFile[] = [];
    const walk = async (parts: string[]) => {
      const dir = await this.directory(parts, false);
      for (const entry of await readdir(/* turbopackIgnore: true */ dir, {
        withFileTypes: true,
      })) {
        const segments = [...parts, entry.name];
        const path = segments.join("/");
        try {
          safeSegments(path);
        } catch {
          continue;
        }
        if (entry.isDirectory()) {
          await walk(segments);
          continue;
        }
        const contentType = mimeFor(entry.name);
        if (!entry.isFile() || !contentType) continue;
        const stat = await lstat(
          /* turbopackIgnore: true */ join(
            /* turbopackIgnore: true */ dir,
            entry.name,
          ),
        );
        if (stat.isFile())
          files.push({
            path,
            url: this.getPublicUrl(path),
            name: entry.name,
            size: stat.size,
            contentType,
            lastModified: stat.mtime.toISOString(),
          });
      }
    };
    try {
      await lstat(/* turbopackIgnore: true */ this.root);
    } catch (error) {
      if (notFound(error)) return [];
      throw error;
    }
    await walk([]);
    return files.sort((a, b) =>
      (b.lastModified ?? "").localeCompare(a.lastModified ?? ""),
    );
  }

  async getUsage() {
    const files = await this.listFiles();
    return {
      usedBytes: files.reduce((sum, f) => sum + (f.size ?? 0), 0),
      objectCount: files.length,
      source: "local-directory",
    };
  }
}
