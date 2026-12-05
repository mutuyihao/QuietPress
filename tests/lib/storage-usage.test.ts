import { randomUUID } from "node:crypto";
import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { S3Storage } from "@/lib/storage/s3";
import type { StorageProvider } from "@/lib/storage/types";
import { getCachedStorageUsage } from "@/lib/storage/usage-cache";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("storage usage scans", () => {
  it("coalesces concurrent scans, reuses the result, and expires it after five minutes", async () => {
    vi.useFakeTimers();
    const getUsage = vi
      .fn()
      .mockResolvedValue({ usedBytes: 12, objectCount: 1 });
    const provider = {
      usageCacheKey: randomUUID(),
      getUsage,
    } as unknown as StorageProvider;
    await Promise.all([
      getCachedStorageUsage(provider),
      getCachedStorageUsage(provider),
    ]);
    expect(getUsage).toHaveBeenCalledOnce();
    await getCachedStorageUsage(provider);
    expect(getUsage).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(300_001);
    await getCachedStorageUsage(provider);
    expect(getUsage).toHaveBeenCalledTimes(2);
  });

  it("does not share usage across buckets and invalidates a bucket after an upload", async () => {
    const send = vi
      .spyOn(S3Client.prototype, "send")
      .mockResolvedValue({ Contents: [] } as never);
    const config = {
      endpoint: "https://storage.example.test",
      region: "auto",
      accessKeyId: "fixture",
      secretAccessKey: "fixture-only",
      publicUrlBase: "https://cdn.example.test",
      bucket: randomUUID(),
    };
    const first = new S3Storage(config);
    const same = new S3Storage(config);
    const other = new S3Storage({ ...config, bucket: randomUUID() });
    await getCachedStorageUsage(first);
    await getCachedStorageUsage(same);
    expect(send).toHaveBeenCalledOnce();
    await getCachedStorageUsage(other);
    expect(send).toHaveBeenCalledTimes(2);
    await first.upload(Buffer.from("image"), "a.png", "image/png");
    await getCachedStorageUsage(same);
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("retries a failed scan instead of caching a false empty bucket", async () => {
    const getUsage = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ usedBytes: 24, objectCount: 2 });
    const provider = { getUsage } as unknown as StorageProvider;
    await expect(getCachedStorageUsage(provider)).rejects.toThrow("offline");
    expect(await getCachedStorageUsage(provider)).toMatchObject({
      usedBytes: 24,
    });
    expect(getUsage).toHaveBeenCalledTimes(2);
  });
});
