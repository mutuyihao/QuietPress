import { z } from "zod";
import type { StorageFilePage, StoragePageOptions, StoredFile } from "./types";

export class InvalidMediaCursorError extends Error {
  constructor() {
    super("媒体分页已失效，请重新读取第一页。");
  }
}

export function encodeStorageCursor(source: string, value: unknown): string {
  return Buffer.from(JSON.stringify({ version: 1, source, value })).toString(
    "base64url",
  );
}

export function decodeStorageCursor(cursor: string, source: string): unknown {
  try {
    if (cursor.length > 16_384 || !/^[A-Za-z0-9_-]+$/.test(cursor))
      throw new Error();
    const decoded = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (decoded.version !== 1 || decoded.source !== source) throw new Error();
    return decoded.value;
  } catch {
    throw new InvalidMediaCursorError();
  }
}

export function mediaPageLimit(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error("媒体分页大小必须介于 1 和 100 之间。");
  return limit;
}

export function matchesMedia(
  file: StoredFile,
  options: StoragePageOptions,
): boolean {
  if (options.kind === "image" && !file.contentType?.startsWith("image/"))
    return false;
  const query = options.query?.trim().toLowerCase();
  return (
    !query ||
    file.path.toLowerCase().includes(query) ||
    file.name.toLowerCase().includes(query)
  );
}

export function isSafeMediaPath(path: string): boolean {
  return (
    Boolean(path) &&
    path.length <= 1024 &&
    !/[\\\0]/.test(path) &&
    path
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
  );
}

const framesSchema = z
  .array(
    z.object({
      prefix: z
        .string()
        .max(1024)
        .refine((path) => path === "" || isSafeMediaPath(path)),
      offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    }),
  )
  .min(1)
  .max(32);

export type DirectoryEntry =
  | StoredFile
  | { directory: string }
  | { skip: true };

/** Bounded directory traversal; following a few folders avoids an empty first page. */
export async function readDirectoryPage(
  source: string,
  options: StoragePageOptions,
  read: (
    prefix: string,
    offset: number,
    limit: number,
  ) => Promise<DirectoryEntry[]>,
): Promise<StorageFilePage> {
  const limit = mediaPageLimit(options.limit);
  const parsed = framesSchema.safeParse(
    options.cursor
      ? decodeStorageCursor(options.cursor, source)
      : [{ prefix: "", offset: 0 }],
  );
  if (!parsed.success) throw new InvalidMediaCursorError();
  const frames = parsed.data;
  const files: StoredFile[] = [];
  for (
    let requests = 0;
    requests < 4 && frames.length && files.length < limit;
    requests++
  ) {
    const frame = frames.at(-1)!;
    const remaining = limit - files.length;
    const entries = await read(frame.prefix, frame.offset, remaining);
    let enteredDirectory = false;
    for (const entry of entries) {
      frame.offset++;
      if ("skip" in entry) continue;
      if ("directory" in entry) {
        if (frames.length >= 32 || !isSafeMediaPath(entry.directory))
          throw new Error("媒体目录层级或路径无效。");
        frames.push({ prefix: entry.directory, offset: 0 });
        enteredDirectory = true;
        break;
      }
      if (matchesMedia(entry, options)) files.push(entry);
    }
    if (!enteredDirectory && entries.length < remaining) frames.pop();
  }
  return {
    files,
    nextCursor: frames.length ? encodeStorageCursor(source, frames) : null,
  };
}
