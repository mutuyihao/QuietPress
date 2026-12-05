import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { DataClient } from "@/lib/db/data-client";
import type { D1Executor } from "@/lib/db/d1/transport";
import type { StorageProvider } from "@/lib/storage/types";

type OperationKind = "database" | "storage" | "auth";
interface OperationLabel {
  kind: OperationKind;
  operation: string;
  table?: string;
}
interface OperationMetrics {
  count: number;
  failed: number;
  totalDurationMs: number;
  maxDurationMs: number;
}
interface Observation {
  requestId: string;
  route: string;
  totals: Record<OperationKind, OperationMetrics>;
  details: Map<string, OperationLabel & OperationMetrics>;
  omittedDetails: number;
}
const requests = new AsyncLocalStorage<Observation>();
const emptyMetrics = (): OperationMetrics => ({
  count: 0,
  failed: 0,
  totalDurationMs: 0,
  maxDurationMs: 0,
});

export function requestIdFor(value?: string | null): string {
  return value && /^[A-Za-z0-9._:-]{1,128}$/.test(value) ? value : randomUUID();
}

export function currentRequestContext() {
  const context = requests.getStore();
  return context
    ? { requestId: context.requestId, route: context.route }
    : undefined;
}

export function withRequestObservation<T>(
  route: string,
  requestId: string,
  operation: () => T,
): T {
  return requests.run(
    {
      requestId,
      route,
      totals: {
        database: emptyMetrics(),
        storage: emptyMetrics(),
        auth: emptyMetrics(),
      },
      details: new Map(),
      omittedDetails: 0,
    },
    operation,
  );
}

function roundMetrics(metrics: OperationMetrics): OperationMetrics {
  return {
    ...metrics,
    totalDurationMs: Math.round(metrics.totalDurationMs * 100) / 100,
    maxDurationMs: Math.round(metrics.maxDurationMs * 100) / 100,
  };
}

export function requestOperationMetrics() {
  const context = requests.getStore();
  if (!context) return undefined;
  return {
    database: roundMetrics(context.totals.database),
    storage: roundMetrics(context.totals.storage),
    auth: roundMetrics(context.totals.auth),
    details: [...context.details.values()].map((detail) => ({
      ...detail,
      ...roundMetrics(detail),
    })),
    omittedDetails: context.omittedDetails,
  };
}

function record(
  context: Observation,
  label: OperationLabel,
  started: number,
  failed: boolean,
) {
  const durationMs = Math.max(0, performance.now() - started);
  const add = (metrics: OperationMetrics) => {
    metrics.count++;
    metrics.failed += Number(failed);
    metrics.totalDurationMs += durationMs;
    metrics.maxDurationMs = Math.max(metrics.maxDurationMs, durationMs);
  };
  add(context.totals[label.kind]);
  const key = `${label.kind}:${label.operation}:${label.table ?? ""}`;
  let detail = context.details.get(key);
  if (!detail) {
    if (context.details.size >= 32) {
      context.omittedDetails++;
      return;
    }
    detail = { ...label, ...emptyMetrics() };
    context.details.set(key, detail);
  }
  add(detail);
}

function resultFailed(value: unknown): boolean {
  return Boolean(
    value && typeof value === "object" && "error" in value && value.error,
  );
}

function trackPromise<T>(
  value: PromiseLike<T>,
  context: Observation,
  label: OperationLabel,
  started: number,
): Promise<T> {
  return Promise.resolve(value).then(
    (result) => {
      record(context, label, started, resultFailed(result));
      return result;
    },
    (error: unknown) => {
      record(context, label, started, true);
      throw error;
    },
  );
}

export function observeOperation<T>(
  kind: OperationKind,
  operation: string,
  work: () => Promise<T>,
): Promise<T> {
  const context = requests.getStore();
  if (!context) return work();
  const started = performance.now();
  const label = {
    kind,
    operation: /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(operation)
      ? operation
      : "other",
  };
  try {
    return trackPromise(work(), context, label, started);
  } catch (error) {
    record(context, label, started, true);
    throw error;
  }
}

// Builders are lazy thenables, not promises. Preserve each execution of .then,
// all chain methods and their original `this`; never cache a query's result.
function observeQuery<T extends object>(
  query: T,
  label: OperationLabel,
  wrappers = new WeakMap<object, object>(),
): T {
  const existing = wrappers.get(query);
  if (existing) return existing as T;
  const proxy = new Proxy(query, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key === "then")
        return (
          resolve?: (value: unknown) => unknown,
          reject?: (error: unknown) => unknown,
        ) => {
          const context = requests.getStore();
          if (!context) return Reflect.apply(value, target, [resolve, reject]);
          const started = performance.now();
          const executionLabel = { ...label };
          let recorded = false;
          const finish = (failed: boolean) => {
            if (!recorded) {
              recorded = true;
              record(context, executionLabel, started, failed);
            }
          };
          try {
            return Reflect.apply(value, target, [
              (result: unknown) => {
                finish(resultFailed(result));
                return resolve ? resolve(result) : result;
              },
              (error: unknown) => {
                finish(true);
                if (reject) return reject(error);
                throw error;
              },
            ]);
          } catch (error) {
            finish(true);
            throw error;
          }
        };
      return (...args: unknown[]) => {
        const executionLabel = { ...label };
        if (
          label.operation !== "rpc" &&
          typeof key === "string" &&
          ["insert", "upsert", "update", "delete"].includes(key)
        )
          executionLabel.operation = key;
        const context = requests.getStore();
        const started = context ? performance.now() : 0;
        let result: unknown;
        try {
          result = Reflect.apply(value, target, args);
        } catch (error) {
          if (context) record(context, executionLabel, started, true);
          throw error;
        }
        if (result instanceof Promise)
          return context
            ? trackPromise(result, context, executionLabel, started)
            : result;
        if (result === target) {
          // D1 mutates a builder in place; PostgREST's from().select/update()
          // creates independent builders whose labels must not affect siblings.
          label.operation = executionLabel.operation;
          return proxy;
        }
        return result && typeof result === "object"
          ? observeQuery(result, executionLabel, wrappers)
          : result;
      };
    },
  });
  wrappers.set(query, proxy);
  wrappers.set(proxy, proxy);
  return proxy;
}

const dataClients = new WeakMap<object, object>();
export function observeDataClient<T extends DataClient>(client: T): T {
  if (!requests.getStore()) return client;
  const existing = dataClients.get(client);
  if (existing) return existing as T;
  const proxy = new Proxy(client, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      if (key !== "from" && key !== "rpc") return value.bind(target);
      return (...args: unknown[]) => {
        const context = requests.getStore();
        if (!context) return Reflect.apply(value, target, args);
        const label: OperationLabel = {
          kind: "database",
          operation: key === "rpc" ? "rpc" : "select",
        };
        if (key === "from")
          label.table =
            typeof args[0] === "string" &&
            /^[a-z_][a-z0-9_]{0,62}$/i.test(args[0])
              ? args[0]
              : "other";
        const started = performance.now();
        try {
          const result: unknown = Reflect.apply(value, target, args);
          if (result instanceof Promise)
            return trackPromise(result, context, label, started);
          return result && typeof result === "object"
            ? observeQuery(result, label)
            : result;
        } catch (error) {
          record(context, label, started, true);
          throw error;
        }
      };
    },
  });
  dataClients.set(client, proxy);
  dataClients.set(proxy, proxy);
  return proxy;
}

function observeMethods<T extends object>(
  target: T,
  kind: OperationKind,
  names: readonly string[],
  cache: WeakMap<object, object>,
): T {
  if (!requests.getStore()) return target;
  const existing = cache.get(target);
  if (existing) return existing as T;
  const proxy = new Proxy(target, {
    get(object, key) {
      const value = Reflect.get(object, key, object);
      if (typeof value !== "function") return value;
      if (typeof key !== "string" || !names.includes(key))
        return value.bind(object);
      return (...args: unknown[]) =>
        observeOperation(kind, key, () => Reflect.apply(value, object, args));
    },
  });
  cache.set(target, proxy);
  cache.set(proxy, proxy);
  return proxy;
}

const executors = new WeakMap<object, object>();
export function observeExecutor(executor: D1Executor): D1Executor {
  return observeMethods(executor, "database", ["query", "batch"], executors);
}
const storageProviders = new WeakMap<object, object>();
export function observeStorageProvider(
  provider: StorageProvider,
): StorageProvider {
  return observeMethods(
    provider,
    "storage",
    ["upload", "delete", "readFile", "getUsage", "listFiles", "listFilesPage"],
    storageProviders,
  );
}

export function requestLogPolicy(status: number, durationMs: number) {
  const rateText = (process.env.QUIETPRESS_LOG_SAMPLE_RATE ?? "0.1").trim();
  const slowText = (process.env.QUIETPRESS_SLOW_REQUEST_MS ?? "1000").trim();
  const configuredRate = rateText ? Number(rateText) : NaN;
  const configuredSlow = slowText ? Number(slowText) : NaN;
  const rate =
    Number.isFinite(configuredRate) &&
    configuredRate >= 0 &&
    configuredRate <= 1
      ? configuredRate
      : 0.1;
  const threshold =
    Number.isFinite(configuredSlow) && configuredSlow >= 0
      ? configuredSlow
      : 1000;
  const slow = durationMs >= threshold;
  if (status >= 500)
    return {
      captureReason: "server_error",
      sampleRate: 1,
      level: "error" as const,
      slow,
    };
  if (status >= 400)
    return {
      captureReason: "client_error",
      sampleRate: 1,
      level: "warn" as const,
      slow,
    };
  if (slow)
    return {
      captureReason: "slow",
      sampleRate: 1,
      level: "warn" as const,
      slow,
    };
  return Math.random() < rate
    ? {
        captureReason: "sampled",
        sampleRate: rate,
        level: "info" as const,
        slow,
      }
    : null;
}
