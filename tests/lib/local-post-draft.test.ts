import { describe, expect, it } from "vitest";
import {
  draftKey,
  listLocalPostDrafts,
  readLocalPostDraft,
  type PostDraftValues,
} from "@/lib/local-post-draft";

const initial: PostDraftValues = {
  title: "Server title",
  content: "Server body",
  excerpt: "",
  coverImageUrl: "",
  selectedTags: [],
  status: "draft",
  seoTitle: "",
  seoDescription: "",
  canonicalUrl: "",
  noindex: false,
};
const olderVersion = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const pending = {
  requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  postId: "article",
  expectedVersion: olderVersion,
  submittedValues: { ...initial, content: "Unconfirmed snapshot" },
  submitStatus: false,
};
function storage(entries: Record<string, string>) {
  const keys = Object.keys(entries);
  return {
    length: keys.length,
    key: (index: number) => keys[index] ?? null,
    getItem: (key: string) => entries[key] ?? null,
  };
}

describe("versioned local drafts", () => {
  it("reads schema 1 without replacing its historical baseline", () => {
    const raw = JSON.stringify({
      schema: 1,
      postId: "article",
      baseVersion: "2026-12-04T00:00:00.000Z",
      baseValues: initial,
      values: { ...initial, content: "Legacy edit" },
      savedAt: "2026-12-04",
    });
    const restored = readLocalPostDraft(raw, "article", {
      ...initial,
      content: "New server body",
    });
    expect(restored?.baseVersion).toBe("2026-12-04T00:00:00.000Z");
    expect(restored?.baseValues.content).toBe("Server body");
    expect(restored?.values.content).toBe("Legacy edit");
  });

  it("reads the oldest new-draft format without mixing it into an existing article", () => {
    const raw = JSON.stringify({ title: "Older title", content: "Older body" });
    expect(readLocalPostDraft(raw, null, initial)?.values.content).toBe(
      "Older body",
    );
    expect(readLocalPostDraft(raw, "article", initial)).toBeNull();
  });

  it("keeps pending snapshots recoverable even when current input matches the server", () => {
    const raw = JSON.stringify({
      schema: 2,
      postId: "article",
      baseVersion: olderVersion,
      baseValues: initial,
      values: initial,
      savedAt: "2026-12-05",
      pendingSubmission: pending,
    });
    const entries = listLocalPostDrafts(
      storage({
        [draftKey("article", "session-a")]: raw,
        draft_v2_broken: "{",
        draft_edit_other: raw,
      }),
      "article",
      initial,
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].draft.pendingSubmission).toEqual(pending);
    expect(entries[0].draft.baseVersion).toBe(olderVersion);
  });

  it("isolates storage keys per session and rejects cross-article pending submissions", () => {
    expect(draftKey(null, "a")).not.toBe(draftKey(null, "b"));
    expect(draftKey("article", "a")).toBe(draftKey(null, "a"));
    const raw = JSON.stringify({
      schema: 2,
      postId: "article",
      baseValues: initial,
      values: initial,
      pendingSubmission: { ...pending, postId: "other-article" },
    });
    expect(readLocalPostDraft(raw, "article", initial)).toBeNull();
  });

  it("hides an unchanged ancestor but keeps a source that another tab has continued editing", () => {
    const ancestor = {
      schema: 2,
      postId: "article",
      baseVersion: olderVersion,
      baseValues: initial,
      values: { ...initial, content: "First draft" },
      savedAt: "2026-12-04",
      storageRevision: "revision-one",
    };
    const descendant = {
      ...ancestor,
      values: { ...initial, content: "Recovered and continued" },
      storageRevision: "revision-two",
      savedAt: "2026-12-05",
      sources: [{ key: "draft_v2_a", revision: "revision-one" }],
    };
    const entries = {
      draft_v2_a: JSON.stringify(ancestor),
      draft_v2_b: JSON.stringify(descendant),
    };
    expect(
      listLocalPostDrafts(storage(entries), "article", initial).map(
        (entry) => entry.key,
      ),
    ).toEqual(["draft_v2_b"]);
    entries.draft_v2_a = JSON.stringify({
      ...ancestor,
      storageRevision: "revision-three",
      values: { ...initial, content: "Other tab continued" },
    });
    expect(
      listLocalPostDrafts(storage(entries), "article", initial),
    ).toHaveLength(2);
  });
});
