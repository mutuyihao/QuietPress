"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  draftKey,
  clearPostDraftContinuation,
  draftRevision,
  isDraftStorageKey,
  listLocalPostDrafts,
  readLocalPostDraft,
  rememberPostDraftContinuation,
  sameDraftValues,
  takePostDraftContinuation,
  type DraftSource,
  type LocalPostDraft,
  type PendingPostSubmission,
  type PostDraftValues,
  type RecoverablePostDraft,
} from "@/lib/local-post-draft";

interface UseLocalDraftOptions {
  postId: string | null;
  serverVersion: string | null;
  initialValues: PostDraftValues;
  values: PostDraftValues;
  onRestore: (values: PostDraftValues) => void;
}
interface DraftState {
  postId: string | null;
  version: string | null;
  values: PostDraftValues;
  draftId: string;
  pending: PendingPostSubmission | null;
  conflictCode: string | null;
  sources: DraftSource[];
}

function recoveredState(entry: RecoverablePostDraft): DraftState {
  const restored = entry.draft;
  return {
    postId: restored.postId,
    version: restored.baseVersion,
    values: restored.baseValues,
    draftId: restored.draftId ?? crypto.randomUUID(),
    pending: restored.pendingSubmission ?? null,
    conflictCode: restored.conflictCode ?? null,
    sources: [
      ...(restored.sources ?? []),
      { key: entry.key, revision: draftRevision(restored, entry.raw) },
    ],
  };
}

export function useLocalDraft({
  postId,
  serverVersion,
  initialValues,
  values,
  onRestore,
}: UseLocalDraftOptions) {
  const [sessionId] = useState(() => crypto.randomUUID());
  const [state, setState] = useState<DraftState>(() => ({
    postId,
    version: serverVersion,
    values: initialValues,
    draftId: crypto.randomUUID(),
    pending: null,
    conflictCode: null,
    sources: [],
  }));
  const [recoveries, setRecoveries] = useState<RecoverablePostDraft[]>([]);
  const [selectedRecoveryKey, setSelectedRecoveryKey] = useState<string | null>(
    null,
  );
  const selectedRecovery =
    recoveries.find((entry) => entry.key === selectedRecoveryKey) ??
    recoveries[0] ??
    null;
  const recovery = selectedRecovery?.draft ?? null;
  const [ready, setReady] = useState(false);
  const [storageFailed, setStorageFailed] = useState(false);
  const [savedLocally, setSavedLocally] = useState(false);
  const [otherSessionChanged, setOtherSessionChanged] = useState(false);
  const latest = useRef<{
    state: DraftState;
    values: PostDraftValues;
    recovery: LocalPostDraft | null;
    ready: boolean;
    onRestore: (values: PostDraftValues) => void;
  }>({ state, values, recovery, ready, onRestore });
  const ownedDraft = useRef<string | null>(null);
  const restoredSource = useRef<RecoverablePostDraft | null>(null);
  const key = draftKey(null, sessionId);
  useLayoutEffect(() => {
    latest.current = { state, values, recovery, ready, onRestore };
  }, [state, values, recovery, ready, onRestore]);
  const dirty = !sameDraftValues(values, state.values);
  const signature = JSON.stringify(values);
  const commitState = (next: DraftState) => {
    latest.current = { ...latest.current, state: next };
    setState(next);
  };

  const flushDraft = useCallback(() => {
    const current = latest.current;
    if (!current.ready || current.recovery) return;
    try {
      if (
        sameDraftValues(current.values, current.state.values) &&
        !current.state.pending &&
        !current.state.conflictCode
      ) {
        if (
          ownedDraft.current !== null &&
          localStorage.getItem(key) === ownedDraft.current
        ) {
          localStorage.removeItem(key);
          ownedDraft.current = null;
        }
      } else {
        // An unedited recovery can keep using its exact source. Fork only on
        // our first change, or when the other tab replaces/removes that copy.
        const source = restoredSource.current;
        if (
          source &&
          !ownedDraft.current &&
          source.draft.postId === current.state.postId &&
          source.draft.baseVersion === current.state.version &&
          (source.draft.conflictCode ?? null) === current.state.conflictCode &&
          (source.draft.pendingSubmission ?? null) === current.state.pending &&
          sameDraftValues(source.draft.values, current.values) &&
          localStorage.getItem(source.key) === source.raw
        ) {
          setStorageFailed(false);
          setSavedLocally(true);
          return;
        }
        const draft: LocalPostDraft = {
          schema: 2,
          sessionId,
          draftId: current.state.draftId,
          storageRevision: crypto.randomUUID(),
          postId: current.state.postId,
          baseVersion: current.state.version,
          baseValues: current.state.values,
          values: current.values,
          savedAt: new Date().toISOString(),
          pendingSubmission: current.state.pending,
          conflictCode: current.state.conflictCode,
          sources: current.state.sources,
        };
        const raw = JSON.stringify(draft);
        localStorage.setItem(key, raw);
        ownedDraft.current = raw;
        restoredSource.current = null;
      }
      setStorageFailed(false);
      setSavedLocally(true);
    } catch {
      setStorageFailed(true);
      setSavedLocally(false);
    }
  }, [key, sessionId]);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      const current = latest.current;
      const continuation = takePostDraftContinuation(
        document,
        current.state.postId,
        current.state.version,
      );
      if (continuation) {
        const restored = recoveredState(continuation);
        latest.current = {
          ...current,
          state: restored,
          values: continuation.draft.values,
          recovery: null,
          ready: true,
        };
        setState(restored);
        current.onRestore(continuation.draft.values);
        setReady(true);
        flushDraft();
        return;
      }
      try {
        setRecoveries(
          listLocalPostDrafts(
            localStorage,
            current.state.postId,
            current.state.values,
          ),
        );
      } catch {
        setStorageFailed(true);
      }
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [flushDraft]);

  useEffect(() => {
    if (!ready || recovery) return;
    const timer = window.setTimeout(flushDraft, 1000);
    return () => window.clearTimeout(timer);
  }, [ready, recovery, signature, state, flushDraft]);

  const confirmLeave = useCallback(() => {
    flushDraft();
    const current = latest.current;
    const leave =
      (!current.state.pending &&
        sameDraftValues(current.values, current.state.values)) ||
      window.confirm("有未保存的修改，确定离开编辑器？");
    if (leave) clearPostDraftContinuation(document, sessionId);
    return leave;
  }, [flushDraft, sessionId]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushDraft();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      flushDraft();
      const current = latest.current;
      if (
        current.state.pending ||
        !sameDraftValues(current.values, current.state.values)
      ) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    const onPageHide = () => {
      flushDraft();
      clearPostDraftContinuation(document, sessionId);
    };
    const onPopState = () => clearPostDraftContinuation(document, sessionId);
    const onLinkClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>("a[href]")
          : null;
      if (
        !link ||
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self")
      )
        return;
      const destination = new URL(link.href, location.href);
      if (
        destination.origin === location.origin &&
        destination.pathname === location.pathname &&
        destination.search === location.search
      )
        return;
      if (!confirmLeave()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onStorage = (event: StorageEvent) => {
      const current = latest.current;
      if (event.storageArea && event.storageArea !== localStorage) return;
      if (!event.key || !isDraftStorageKey(event.key, current.state.postId))
        return;
      if (event.key === restoredSource.current?.key) flushDraft();
      if (event.key === key) {
        if (event.newValue !== ownedDraft.current) {
          setOtherSessionChanged(true);
          flushDraft();
        }
        return;
      }
      try {
        const raw = event.newValue ?? event.oldValue;
        if (
          raw &&
          readLocalPostDraft(raw, current.state.postId, current.state.values)
        )
          setOtherSessionChanged(true);
      } catch {
        /* Ignore malformed external entries. */
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("storage", onStorage);
    document.addEventListener("click", onLinkClick, true);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("click", onLinkClick, true);
      flushDraft();
    };
  }, [confirmLeave, flushDraft, key, sessionId]);

  const dismissRecovery = () => {
    latest.current = { ...latest.current, recovery: null };
    setRecoveries([]);
  };
  const discardRecovery = () => {
    if (selectedRecovery) {
      try {
        if (
          localStorage.getItem(selectedRecovery.key) === selectedRecovery.raw
        ) {
          localStorage.removeItem(selectedRecovery.key);
          for (const source of selectedRecovery.draft.sources ?? []) {
            const raw = localStorage.getItem(source.key);
            if (!raw) continue;
            const parsed = readLocalPostDraft(
              raw,
              selectedRecovery.draft.postId,
              selectedRecovery.draft.baseValues,
            );
            if (parsed && draftRevision(parsed, raw) === source.revision)
              localStorage.removeItem(source.key);
          }
        }
      } catch {
        setStorageFailed(true);
      }
    }
    dismissRecovery();
  };
  const restoreRecovery = () => {
    if (!selectedRecovery) return;
    const restored = selectedRecovery.draft;
    restoredSource.current = selectedRecovery;
    // Never silently rebase an old draft onto the freshly loaded article.
    const next = recoveredState(selectedRecovery);
    if (next.postId && !next.pending && next.version !== serverVersion)
      next.conflictCode = "POST_CONFLICT";
    commitState(next);
    latest.current = {
      ...latest.current,
      recovery: null,
      values: restored.values,
    };
    setRecoveries([]);
    onRestore(restored.values);
    flushDraft();
  };

  const beginSubmission = (): PendingPostSubmission | null => {
    const current = latest.current;
    if (current.state.pending) return current.state.pending;
    if (current.state.conflictCode) return null;
    if (current.state.postId && !current.state.version) {
      commitState({ ...current.state, conflictCode: "POST_CONFLICT" });
      flushDraft();
      return null;
    }
    const pending: PendingPostSubmission = {
      requestId: crypto.randomUUID(),
      postId: current.state.postId,
      expectedVersion: current.state.version,
      submittedValues: structuredClone(current.values),
      submitStatus:
        !current.state.postId ||
        current.values.status !== current.state.values.status ||
        (current.values.status === "scheduled" &&
          current.values.scheduledAt !== current.state.values.scheduledAt),
      clearSchedule:
        current.state.values.status === "scheduled" &&
        (current.values.status === "draft" ||
          current.values.status === "archived"),
    };
    commitState({ ...current.state, pending });
    flushDraft();
    return pending;
  };

  const submissionFailed = (code?: string) => {
    // Unknown failures may occur after commit. Keep their request and snapshot.
    if (
      !code ||
      ![
        "POST_CONFLICT",
        "REQUEST_ID_REUSED",
        "POST_NOT_FOUND",
        "TAG_SELECTION_INVALID",
        "INVALID_SCHEDULE",
        "VALIDATION_ERROR",
        "INVALID_REQUEST",
      ].includes(code)
    )
      return;
    const current = latest.current;
    const conflictCode = [
      "POST_CONFLICT",
      "REQUEST_ID_REUSED",
      "POST_NOT_FOUND",
    ].includes(code)
      ? code
      : null;
    commitState({ ...current.state, pending: null, conflictCode });
    flushDraft();
  };
  const markSaved = (
    submitted: PostDraftValues,
    savedPostId: string,
    contentVersion: string,
  ) => {
    const current = latest.current;
    const hasFurtherEdits = !sameDraftValues(current.values, submitted);
    const sources = current.state.sources;
    commitState({
      ...current.state,
      postId: savedPostId,
      version: contentVersion,
      values: submitted,
      pending: null,
      conflictCode: null,
      sources: [],
    });
    try {
      for (const source of sources) {
        const raw = localStorage.getItem(source.key);
        if (!raw) continue;
        const parsed = readLocalPostDraft(
          raw,
          current.state.postId,
          current.state.values,
        );
        if (parsed && draftRevision(parsed, raw) === source.revision)
          localStorage.removeItem(source.key);
      }
    } catch {
      setStorageFailed(true);
    }
    flushDraft();
    if (hasFurtherEdits) {
      rememberPostDraftContinuation(document, {
        sessionId,
        postId: savedPostId,
        contentVersion,
        read: () => {
          const active = latest.current;
          const raw = ownedDraft.current;
          const stored = raw ? (JSON.parse(raw) as LocalPostDraft) : null;
          const snapshot: LocalPostDraft = {
            schema: 2,
            sessionId,
            draftId: active.state.draftId,
            storageRevision: stored?.storageRevision ?? crypto.randomUUID(),
            postId: active.state.postId,
            baseVersion: active.state.version,
            baseValues: active.state.values,
            values: active.values,
            pendingSubmission: active.state.pending,
            conflictCode: active.state.conflictCode,
            savedAt: new Date().toISOString(),
            sources: active.state.sources,
          };
          return { key, raw: raw ?? JSON.stringify(snapshot), draft: snapshot };
        },
      });
    } else clearPostDraftContinuation(document, sessionId);
    return hasFurtherEdits;
  };
  const useReviewedServerVersion = (
    version: string,
    serverValues: PostDraftValues,
  ) => {
    const current = latest.current;
    if (current.state.pending) return;
    commitState({
      ...current.state,
      version,
      values: serverValues,
      conflictCode: null,
    });
    flushDraft();
  };
  const startAsNewDraft = () => {
    const current = latest.current;
    if (current.state.pending || !current.state.conflictCode) return;
    const copy = { ...current.values, status: "draft" as const };
    delete copy.scheduledAt;
    clearPostDraftContinuation(document, sessionId);
    commitState({
      postId: null,
      version: null,
      draftId: crypto.randomUUID(),
      values: { ...copy, title: "", content: "" },
      pending: null,
      conflictCode: null,
      sources: [],
    });
    latest.current = { ...latest.current, values: copy };
    current.onRestore(copy);
    flushDraft();
  };
  const clearDraft = () => {
    clearPostDraftContinuation(document, sessionId);
    const current = latest.current;
    commitState({
      ...current.state,
      values: current.values,
      pending: null,
      conflictCode: null,
    });
    flushDraft();
  };
  const versionConflict =
    recovery &&
    state.postId !== null &&
    (recovery.baseVersion !== null
      ? recovery.baseVersion !== serverVersion
      : !sameDraftValues(recovery.baseValues, initialValues));

  return {
    postId: state.postId,
    version: state.version,
    startAsNewDraft,
    savedValues: state.values,
    pendingSubmission: state.pending,
    conflictCode: state.conflictCode,
    dirty,
    ready,
    recovery,
    recoveries,
    selectedRecoveryKey: selectedRecovery?.key ?? "",
    selectRecovery: setSelectedRecoveryKey,
    versionConflict,
    restoreRecovery,
    discardRecovery,
    dismissRecovery,
    beginSubmission,
    submissionFailed,
    useReviewedServerVersion,
    clearDraft,
    markSaved,
    flushDraft,
    confirmLeave,
    storageFailed,
    savedLocally,
    otherSessionChanged,
  };
}
