import type { PostStatus } from "@/lib/types";

export interface PostDraftValues {
  title: string;
  content: string;
  excerpt: string;
  coverImageUrl: string;
  selectedTags: string[];
  status: PostStatus;
  scheduledAt?: string;
  seoTitle: string;
  seoDescription: string;
  canonicalUrl: string;
  noindex: boolean;
}

export interface LocalPostDraft {
  schema: 1 | 2;
  draftId?: string;
  sessionId?: string;
  storageRevision?: string;
  postId: string | null;
  baseVersion: string | null;
  baseValues: PostDraftValues;
  values: PostDraftValues;
  savedAt: string;
  pendingSubmission?: PendingPostSubmission | null;
  conflictCode?: string | null;
  sources?: DraftSource[];
}

export interface PendingPostSubmission {
  requestId: string;
  postId: string | null;
  expectedVersion: string | null;
  submittedValues: PostDraftValues;
  submitStatus: boolean;
  clearSchedule?: boolean;
}

export interface DraftSource {
  key: string;
  revision: string;
}

export interface RecoverablePostDraft {
  key: string;
  raw: string;
  draft: LocalPostDraft;
}

interface PostDraftContinuation {
  sessionId: string;
  postId: string;
  contentVersion: string;
  read: () => RecoverablePostDraft;
}

// Server Action refreshes can remount the editor within the same document.
// This transient handoff never survives a real reload or crosses browser tabs.
const continuations = new WeakMap<object, PostDraftContinuation>();

export function rememberPostDraftContinuation(
  scope: object,
  continuation: PostDraftContinuation,
) {
  continuations.set(scope, continuation);
}

export function clearPostDraftContinuation(scope: object, sessionId?: string) {
  if (!sessionId || continuations.get(scope)?.sessionId === sessionId)
    continuations.delete(scope);
}

export function takePostDraftContinuation(
  scope: object,
  postId: string | null,
  contentVersion: string | null,
): RecoverablePostDraft | null {
  const continuation = continuations.get(scope);
  // A refresh of /new can precede the transition to the newly created article.
  if (!continuation || !postId) return null;
  continuations.delete(scope);
  if (
    continuation.postId !== postId ||
    continuation.contentVersion !== contentVersion
  )
    return null;
  const entry = continuation.read();
  return entry.draft.postId === postId &&
    entry.draft.baseVersion === contentVersion &&
    !entry.draft.pendingSubmission
    ? entry
    : null;
}

export function draftKey(postId: string | null, sessionId?: string): string {
  if (sessionId) return `draft_v2_${sessionId}`;
  return postId ? `draft_edit_${postId}` : "draft_new";
}

export function isDraftStorageKey(key: string, postId: string | null) {
  return key.startsWith("draft_v2_") || key === draftKey(postId);
}

export function draftRevision(draft: LocalPostDraft, raw: string): string {
  return draft.storageRevision ?? raw;
}

export function sameDraftValues(
  a: PostDraftValues,
  b: PostDraftValues,
): boolean {
  return (
    (
      [
        "title",
        "content",
        "excerpt",
        "coverImageUrl",
        "status",
        "seoTitle",
        "seoDescription",
        "canonicalUrl",
        "noindex",
      ] as const
    ).every((key) => a[key] === b[key]) &&
    (a.status !== "scheduled" ||
      (a.scheduledAt ?? "") === (b.scheduledAt ?? "")) &&
    [...a.selectedTags].sort().join("\0") ===
      [...b.selectedTags].sort().join("\0")
  );
}

function parseValues(
  value: unknown,
  fallback: PostDraftValues,
): PostDraftValues | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const source = value as Record<string, unknown>;
  const result = { ...fallback };
  for (const key of [
    "title",
    "content",
    "excerpt",
    "coverImageUrl",
    "seoTitle",
    "seoDescription",
    "canonicalUrl",
  ] as const) {
    if (typeof source[key] === "string") result[key] = source[key];
  }
  if (Array.isArray(source.selectedTags)) {
    result.selectedTags = source.selectedTags.filter(
      (item): item is string => typeof item === "string",
    );
  }
  if (
    ["draft", "published", "archived", "scheduled"].includes(
      String(source.status),
    )
  )
    result.status = source.status as PostStatus;
  if (result.status !== "scheduled") delete result.scheduledAt;
  else if (typeof source.scheduledAt === "string")
    result.scheduledAt = source.scheduledAt;
  if (typeof source.noindex === "boolean") result.noindex = source.noindex;
  return result;
}

export function readLocalPostDraft(
  raw: string,
  postId: string | null,
  initial: PostDraftValues,
): LocalPostDraft | null {
  const stored: unknown = JSON.parse(raw);
  if (!stored || typeof stored !== "object" || Array.isArray(stored))
    return null;
  const source = stored as Record<string, unknown>;
  if (source.schema === 1 || source.schema === 2) {
    if (source.postId !== postId) return null;
    const values = parseValues(source.values, initial);
    const baseValues = parseValues(source.baseValues, initial);
    if (!values || !baseValues) return null;
    let pendingSubmission: PendingPostSubmission | null = null;
    if (source.pendingSubmission != null) {
      const pending = source.pendingSubmission as Record<string, unknown>;
      const submittedValues = parseValues(pending.submittedValues, initial);
      if (
        typeof pending.requestId !== "string" ||
        pending.postId !== postId ||
        (pending.postId !== null && typeof pending.postId !== "string") ||
        (pending.expectedVersion !== null &&
          typeof pending.expectedVersion !== "string") ||
        typeof pending.submitStatus !== "boolean" ||
        !submittedValues
      )
        return null;
      pendingSubmission = {
        requestId: pending.requestId,
        postId: pending.postId as string | null,
        expectedVersion: pending.expectedVersion as string | null,
        submittedValues,
        submitStatus: pending.submitStatus,
        ...(pending.clearSchedule === true ? { clearSchedule: true } : {}),
      };
    }
    return {
      schema: source.schema,
      draftId: typeof source.draftId === "string" ? source.draftId : undefined,
      sessionId:
        typeof source.sessionId === "string" ? source.sessionId : undefined,
      storageRevision:
        typeof source.storageRevision === "string"
          ? source.storageRevision
          : undefined,
      postId,
      values,
      baseValues,
      baseVersion:
        typeof source.baseVersion === "string" ? source.baseVersion : null,
      savedAt: typeof source.savedAt === "string" ? source.savedAt : "",
      pendingSubmission,
      conflictCode:
        typeof source.conflictCode === "string" ? source.conflictCode : null,
      sources: Array.isArray(source.sources)
        ? source.sources.filter(
            (item): item is DraftSource =>
              Boolean(item) &&
              typeof item.key === "string" &&
              isDraftStorageKey(item.key, postId) &&
              typeof item.revision === "string",
          )
        : [],
    };
  }
  // Preserve recoverability of drafts written before versioned full-form drafts.
  if (postId !== null || !("title" in source || "content" in source))
    return null;
  const values = parseValues(source, initial);
  return values
    ? {
        schema: 1,
        postId,
        baseVersion: null,
        baseValues: initial,
        values,
        savedAt: "",
      }
    : null;
}

export function listLocalPostDrafts(
  storage: Pick<Storage, "length" | "key" | "getItem">,
  postId: string | null,
  initial: PostDraftValues,
): RecoverablePostDraft[] {
  const drafts: RecoverablePostDraft[] = [];
  for (let index = 0; index < storage.length; index++) {
    const key = storage.key(index);
    if (!key || !isDraftStorageKey(key, postId)) continue;
    try {
      const raw = storage.getItem(key);
      if (!raw) continue;
      const draft = readLocalPostDraft(raw, postId, initial);
      if (
        draft &&
        (!sameDraftValues(draft.values, initial) ||
          draft.pendingSubmission ||
          draft.conflictCode)
      ) {
        drafts.push({ key, raw, draft });
      }
    } catch {
      // One damaged entry must not hide the other recoverable copies.
    }
  }
  // Recovering makes an independent copy. Hide only the exact ancestor snapshot;
  // an older tab that has continued writing gets a new revision and stays visible.
  const superseded = new Map<string, Set<string>>();
  for (const entry of drafts) {
    for (const source of entry.draft.sources ?? []) {
      const revisions = superseded.get(source.key) ?? new Set<string>();
      revisions.add(source.revision);
      superseded.set(source.key, revisions);
    }
  }
  return drafts
    .filter(
      (entry) =>
        !superseded.get(entry.key)?.has(draftRevision(entry.draft, entry.raw)),
    )
    .sort((a, b) => b.draft.savedAt.localeCompare(a.draft.savedAt));
}
