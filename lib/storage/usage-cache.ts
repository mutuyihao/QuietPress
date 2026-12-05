import type { StorageProvider, StorageUsage } from "./types";

const TTL_MS = 5 * 60_000;
const MAX_ENTRIES = 32;
interface Entry {
  expires: number;
  value: Promise<StorageUsage>;
}
const shared = new Map<string, Entry>();
const instances = new WeakMap<StorageProvider, Entry>();

export function invalidateStorageUsage(provider: StorageProvider) {
  if (provider.usageCacheKey) shared.delete(provider.usageCacheKey);
  instances.delete(provider);
}

export function getCachedStorageUsage(
  provider: StorageProvider,
): Promise<StorageUsage> {
  const key = provider.usageCacheKey;
  const cached = key ? shared.get(key) : instances.get(provider);
  if (cached && cached.expires > Date.now()) return cached.value;
  if (!provider.getUsage)
    return Promise.reject(new Error("当前存储适配器尚未实现用量扫描。"));
  const entry: Entry = {
    expires: Date.now() + TTL_MS,
    value: provider.getUsage().catch((error) => {
      // A failed older request must not remove a newer result after invalidation.
      const current = key ? shared.get(key) : instances.get(provider);
      if (current === entry) invalidateStorageUsage(provider);
      throw error;
    }),
  };
  if (key) {
    shared.delete(key);
    shared.set(key, entry);
    while (shared.size > MAX_ENTRIES)
      shared.delete(shared.keys().next().value!);
  } else instances.set(provider, entry);
  return entry.value;
}
