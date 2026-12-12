// @vitest-environment jsdom
import { createElement, forwardRef, useImperativeHandle } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PostEditor } from "@/components/post-editor";
import type { PostWithTags } from "@/lib/types";
import { clearPostDraftContinuation } from "@/lib/local-post-draft";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  readLatest: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));
vi.mock("@/lib/actions", () => ({
  createPost: mocks.create,
  updatePost: mocks.update,
  deletePost: mocks.remove,
  readPostForConflict: mocks.readLatest,
}));
vi.mock("@/components/ui/lazy-toast", () => ({ toast: mocks.toast }));
vi.mock("@/components/media-picker-dialog", () => ({
  MediaPickerDialog: () => null,
}));
vi.mock("@/components/post-editor/cover-panel", () => ({
  CoverPanel: () => null,
}));
vi.mock("@/components/rich-markdown-editor", () => ({
  RichMarkdownEditor: forwardRef(function Editor(
    props: { markdown: string; onChange: (value: string) => void },
    ref,
  ) {
    useImperativeHandle(ref, () => ({ getMarkdown: () => props.markdown }));
    return createElement("textarea", {
      "aria-label": "正文",
      value: props.markdown,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
        props.onChange(e.target.value),
    });
  }),
}));
const post: PostWithTags = {
  id: "11111111-1111-4111-8111-111111111111",
  title: "服务器标题",
  slug: "server-post",
  content_markdown: "服务器正文",
  excerpt: "",
  cover_image_url: null,
  status: "draft",
  seo_title: null,
  seo_description: null,
  canonical_url: null,
  noindex: false,
  reading_time_minutes: 1,
  views_count: 0,
  published_at: null,
  created_at: "2026-12-04T00:00:00.000Z",
  updated_at: "2026-12-04T00:00:00.000Z",
  author_id: null,
  tags: [],
  content_version: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};
const nextVersion = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
function ack(contentVersion = nextVersion) {
  return {
    success: true as const,
    postId: post.id,
    contentVersion,
    slug: post.slug,
    replayed: false,
  };
}
function storedDrafts(postId: string | null = post.id) {
  return Object.entries(localStorage).flatMap(([key, raw]) => {
    if (!key.startsWith("draft_")) return [];
    try {
      const value = JSON.parse(raw);
      return value.postId === postId ? [{ key, raw, value }] : [];
    } catch {
      return [];
    }
  });
}
function storedDraftText(postId: string | null = post.id) {
  const drafts = storedDrafts(postId);
  return drafts.length ? drafts.map((entry) => entry.raw).join("\n") : null;
}
async function editor(value?: PostWithTags) {
  const result = render(
    createElement(PostEditor, { post: value, allTags: [] }),
  );
  await act(async () => {});
  return result;
}
function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function flush() {
  fireEvent(window, new Event("pagehide"));
}
afterEach(() => {
  cleanup();
  clearPostDraftContinuation(document);
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});
beforeEach(() => {
  vi.resetAllMocks();
  clearPostDraftContinuation(document);
  localStorage.clear();
  vi.spyOn(window, "confirm").mockReturnValue(false);
});

async function acknowledgedContinuation(existing?: PostWithTags) {
  let finish!: (result: ReturnType<typeof ack>) => void;
  const save = existing ? mocks.update : mocks.create;
  save.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const view = await editor(existing);
  if (!existing) change("标题", "刚创建的文章");
  change("正文", "已提交快照");
  fireEvent.click(
    screen.getByRole("button", { name: existing ? "更新" : "创建" }),
  );
  await waitFor(() => expect(save).toHaveBeenCalledOnce());
  change("正文", "保存期间的续写");
  await act(async () => finish(ack()));
  await screen.findByRole("button", { name: "更新" });
  const savedPost = {
    ...post,
    title: existing?.title ?? "刚创建的文章",
    content_markdown: "已提交快照",
    content_version: nextVersion,
  };
  return { view, savedPost };
}

describe("post editor draft recovery", () => {
  it("persists edits to an existing article and asks before restoring after reload", async () => {
    const first = await editor(post);
    change("标题", "本地标题");
    change("正文", "未保存正文");
    flush();
    first.unmount();
    await editor(post);
    await screen.findByRole("button", { name: "恢复本地草稿" });
    expect((screen.getByLabelText("标题") as HTMLInputElement).value).toBe(
      "服务器标题",
    );
    fireEvent.click(screen.getByRole("button", { name: "恢复本地草稿" }));
    expect((screen.getByLabelText("标题") as HTMLInputElement).value).toBe(
      "本地标题",
    );
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "未保存正文",
    );
  });
  it("shows a version conflict without overwriting a newer server article", async () => {
    const first = await editor(post);
    change("正文", "旧版本上的本地修改");
    flush();
    first.unmount();
    await editor({
      ...post,
      title: "服务器新标题",
      content_markdown: "服务器新正文",
      updated_at: "2026-12-04T01:00:00.000Z",
      content_version: nextVersion,
    });
    await screen.findByText(/服务器文章已更新/);
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "服务器新正文",
    );
    fireEvent.click(screen.getByRole("button", { name: "使用服务器版本" }));
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "服务器新正文",
    );
    expect(storedDraftText()).toBeNull();
  });
  it("restores every new-article field including SEO, status and noindex", async () => {
    const first = await editor();
    change("标题", "新草稿");
    change("正文", "新正文");
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    change("SEO 标题", "搜索标题");
    change("SEO 描述", "搜索摘要");
    change("Canonical URL", "https://example.test/original");
    fireEvent.click(screen.getByLabelText("禁止搜索引擎索引"));
    change("状态", "archived");
    flush();
    first.unmount();
    await editor();
    fireEvent.click(
      await screen.findByRole("button", { name: "恢复本地草稿" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect((screen.getByLabelText("SEO 标题") as HTMLInputElement).value).toBe(
      "搜索标题",
    );
    expect(
      (screen.getByLabelText("SEO 描述") as HTMLTextAreaElement).value,
    ).toBe("搜索摘要");
    expect(
      (screen.getByLabelText("Canonical URL") as HTMLInputElement).value,
    ).toBe("https://example.test/original");
    expect(
      (screen.getByLabelText("禁止搜索引擎索引") as HTMLInputElement).checked,
    ).toBe(true);
    expect((screen.getByLabelText("状态") as HTMLSelectElement).value).toBe(
      "archived",
    );
  });
  it("protects unsaved navigation and flushes the draft before the warning", async () => {
    await editor(post);
    change("正文", "不能丢失");
    const event = new Event("beforeunload", { cancelable: true });
    fireEvent(window, event);
    expect(event.defaultPrevented).toBe(true);
    expect(storedDraftText()).toContain("不能丢失");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(window.confirm).toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
  });
  it("keeps text typed while an update is in flight and only leaves after the latest text is saved", async () => {
    let resolve!: (value: { success: true }) => void;
    mocks.update.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await editor(post);
    change("正文", "已提交快照");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    change("正文", "请求期间继续输入");
    await act(async () => resolve(ack()));
    expect(mocks.push).not.toHaveBeenCalled();
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "请求期间继续输入",
    );
    flush();
    expect(storedDraftText()).toContain("请求期间继续输入");
    mocks.update.mockResolvedValueOnce(ack());
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin"));
    expect(storedDraftText()).toBeNull();
  });
  it("uses the created article for the next save when typing continues during creation", async () => {
    let resolve!: (value: { success: true; postId: string }) => void;
    window.history.replaceState(null, "", "/admin/posts/new");
    mocks.create.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    await editor();
    change("标题", "新文章");
    change("正文", "创建快照");
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    change("正文", "创建时继续写");
    await act(async () => resolve(ack()));
    expect(mocks.push).not.toHaveBeenCalled();
    flush();
    expect(storedDraftText()).toContain("创建时继续写");
    expect(localStorage.getItem("draft_new")).toBeNull();
    expect(window.location.pathname).toBe(`/admin/posts/${post.id}`);
    mocks.update.mockResolvedValueOnce(ack());
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() =>
      expect(mocks.update).toHaveBeenCalledWith(post.id, expect.any(FormData)),
    );
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });
  it("does not offer one article's local edits while editing another article", async () => {
    const first = await editor(post);
    change("正文", "第一篇的本地修改");
    flush();
    first.unmount();
    await editor({ ...post, id: "22222222-2222-4222-8222-222222222222" });
    expect(screen.queryByRole("button", { name: "恢复本地草稿" })).toBeNull();
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "服务器正文",
    );
    expect(storedDraftText()).toContain("第一篇的本地修改");
  });
  it("keeps a failed submission recoverable and allows a retry", async () => {
    mocks.update.mockResolvedValueOnce({
      success: false,
      error: "network failed",
    });
    await editor(post);
    change("正文", "失败后保留的内容");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("network failed"),
    );
    flush();
    expect(storedDraftText()).toContain("失败后保留的内容");
    expect(mocks.push).not.toHaveBeenCalled();
    mocks.update.mockResolvedValueOnce(ack());
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin"));
  });
  it("cancels an internal navigation link when unsaved changes are not discarded", async () => {
    await editor(post);
    change("正文", "尚未保存");
    const link = document.createElement("a");
    link.href = "/admin";
    link.textContent = "文章列表";
    document.body.append(link);
    try {
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      fireEvent(link, click);
      expect(click.defaultPrevented).toBe(true);
      expect(storedDraftText()).toContain("尚未保存");
    } finally {
      link.remove();
    }
  });
  it("warns when browser storage fails rather than claiming a saved local draft", async () => {
    await editor(post);
    change("正文", "保存空间不足时的文字");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    flush();
    expect(screen.getByRole("alert").textContent).toContain("本机草稿保存失败");
    const event = new Event("beforeunload", { cancelable: true });
    fireEvent(window, event);
    expect(event.defaultPrevented).toBe(true);
  });
  it("does not erase another tab's draft when an unchanged editor leaves", async () => {
    await editor(post);
    localStorage.setItem(
      `draft_edit_${post.id}`,
      "another tab's unsaved draft",
    );
    flush();
    expect(localStorage.getItem(`draft_edit_${post.id}`)).toBe(
      "another tab's unsaved draft",
    );
  });

  it("replays an uncertain update unchanged, then saves continued typing against the acknowledged version", async () => {
    mocks.update.mockResolvedValueOnce({ success: false, error: "响应中断" });
    await editor(post);
    change("正文", "第一次提交的正文");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    const original = mocks.update.mock.calls[0][1] as FormData;
    await screen.findByRole("button", { name: "更新" });
    expect(original.get("expected_version")).toBe(post.content_version);
    expect(storedDrafts()[0].value.pendingSubmission.requestId).toBe(
      original.get("request_id"),
    );
    change("正文", "提交后继续输入");
    mocks.readLatest.mockResolvedValueOnce({
      success: true,
      post: { ...post, content_version: nextVersion },
    });
    mocks.update.mockResolvedValueOnce({ ...ack(), replayed: true });
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
    await screen.findByRole("button", { name: "更新" });
    const replay = mocks.update.mock.calls[1][1] as FormData;
    expect([...replay.entries()]).toEqual([...original.entries()]);
    expect(mocks.push).not.toHaveBeenCalled();
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "提交后继续输入",
    );
    expect(storedDrafts()[0].value.baseVersion).toBe(nextVersion);
    expect(storedDrafts()[0].value.pendingSubmission).toBeNull();
    mocks.update.mockResolvedValueOnce(
      ack("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    );
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(3));
    const continued = mocks.update.mock.calls[2][1] as FormData;
    expect(continued.get("request_id")).not.toBe(original.get("request_id"));
    expect(continued.get("expected_version")).toBe(nextVersion);
    expect(continued.get("content_markdown")).toBe("提交后继续输入");
  });

  it("retains an uncertain creation request across reload and never replaces its submitted snapshot with later edits", async () => {
    mocks.create.mockRejectedValueOnce(
      new Error("connection lost after commit"),
    );
    const firstEditor = await editor();
    change("标题", "需要重放的新文章");
    change("正文", "创建快照");
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
    const firstRequest = mocks.create.mock.calls[0][0] as FormData;
    change("正文", "未确认时仍在续写");
    flush();
    firstEditor.unmount();
    await editor();
    fireEvent.click(
      await screen.findByRole("button", { name: "恢复本地草稿" }),
    );
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "未确认时仍在续写",
    );
    mocks.readLatest.mockResolvedValueOnce({
      success: true,
      post: { ...post, content_version: nextVersion },
    });
    mocks.create.mockResolvedValueOnce({ ...ack(), replayed: true });
    fireEvent.click(screen.getByRole("button", { name: "创建" }));
    await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
    expect([...(mocks.create.mock.calls[1][0] as FormData).entries()]).toEqual([
      ...firstRequest.entries(),
    ]);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.push).not.toHaveBeenCalled();
    expect(storedDrafts()[0].value.values.content).toBe("未确认时仍在续写");
    expect(storedDrafts()[0].value.baseVersion).toBe(nextVersion);
  });

  it("keeps two new editing sessions independent and lets the author choose either recovery", async () => {
    const left = await editor();
    const right = await editor();
    const leftUi = within(left.container);
    const rightUi = within(right.container);
    fireEvent.change(leftUi.getByPlaceholderText("文章标题"), {
      target: { value: "第一篇独立草稿" },
    });
    fireEvent.change(leftUi.getByLabelText("正文"), {
      target: { value: "第一篇正文" },
    });
    fireEvent.change(rightUi.getByPlaceholderText("文章标题"), {
      target: { value: "第二篇独立草稿" },
    });
    fireEvent.change(rightUi.getByLabelText("正文"), {
      target: { value: "第二篇正文" },
    });
    flush();
    const entries = storedDrafts(null);
    expect(entries).toHaveLength(2);
    expect(new Set(entries.map((entry) => entry.value.sessionId)).size).toBe(2);
    expect(new Set(entries.map((entry) => entry.value.draftId)).size).toBe(2);
    const external = entries.find(
      (entry) => entry.value.values.title === "第二篇独立草稿",
    )!;
    fireEvent(
      window,
      new StorageEvent("storage", {
        key: external.key,
        newValue: external.raw,
        storageArea: localStorage,
      }),
    );
    expect(leftUi.getByText(/另一标签页的草稿已变化/)).toBeTruthy();
    expect((leftUi.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "第一篇正文",
    );
    left.unmount();
    right.unmount();
    await editor();
    const options = screen.getByLabelText(
      "选择要恢复的草稿",
    ) as HTMLSelectElement;
    expect(options.options).toHaveLength(2);
    const choice = storedDrafts(null).find(
      (entry) => entry.value.values.title === "第一篇独立草稿",
    )!;
    fireEvent.change(options, { target: { value: choice.key } });
    fireEvent.click(screen.getByRole("button", { name: "恢复本地草稿" }));
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "第一篇正文",
    );
    expect(storedDraftText(null)).toContain("第二篇正文");
  });

  it("allows a separate new draft without discarding an existing recovery", async () => {
    const firstEditor = await editor();
    change("标题", "原有草稿");
    flush();
    firstEditor.unmount();
    await editor();
    fireEvent.click(
      await screen.findByRole("button", { name: "另写一篇，保留这些草稿" }),
    );
    change("标题", "另一篇草稿");
    flush();
    expect(
      storedDrafts(null)
        .map((entry) => entry.value.values.title)
        .sort(),
    ).toEqual(["另一篇草稿", "原有草稿"].sort());
  });

  it("requires a fresh server read and explicit review before rebasing a conflict", async () => {
    mocks.update.mockResolvedValueOnce({
      success: false,
      code: "POST_CONFLICT",
      error: "服务器版本冲突",
    });
    mocks.readLatest.mockResolvedValueOnce({
      success: true,
      post: {
        ...post,
        content_markdown: "另一设备的最新正文",
        content_version: nextVersion,
      },
    });
    await editor(post);
    change("正文", "必须保留的本地输入");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await screen.findByRole("region", { name: "核对文章冲突" });
    expect(storedDrafts()[0].value.pendingSubmission).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "更新" }));
    expect(mocks.update).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "读取最新服务器版本" }));
    await screen.findByText("另一设备的最新正文");
    expect(mocks.readLatest).toHaveBeenCalledWith(post.id);
    const continueButton = screen.getByRole("button", {
      name: "以此版本为基准继续编辑",
    }) as HTMLButtonElement;
    expect(continueButton.disabled).toBe(true);
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "必须保留的本地输入",
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "我已核对服务器版本，保留当前输入继续编辑",
      }),
    );
    fireEvent.click(continueButton);
    mocks.update.mockResolvedValueOnce(ack());
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
    expect(
      (mocks.update.mock.calls[1][1] as FormData).get("expected_version"),
    ).toBe(nextVersion);
    expect(
      (mocks.update.mock.calls[1][1] as FormData).get("content_markdown"),
    ).toBe("必须保留的本地输入");
  });

  it("preserves the old baseline after restoring an outdated draft and blocks silent overwrite", async () => {
    const firstEditor = await editor(post);
    change("正文", "旧版本的草稿正文");
    flush();
    firstEditor.unmount();
    await editor({
      ...post,
      content_version: nextVersion,
      content_markdown: "服务端已更新",
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "恢复本地草稿" }),
    );
    flush();
    expect(
      storedDrafts().every(
        (entry) => entry.value.baseVersion === post.content_version,
      ),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    expect(mocks.update).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "核对文章冲突" })).toBeTruthy();
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "旧版本的草稿正文",
    );
  });

  it("persists the request before sending and allocates a new request after a definitive validation rejection", async () => {
    mocks.update.mockImplementationOnce(async (_id: string, data: FormData) => {
      expect(storedDrafts()[0].value.pendingSubmission.requestId).toBe(
        data.get("request_id"),
      );
      return {
        success: false,
        code: "VALIDATION_ERROR",
        error: "字段校验失败",
      };
    });
    await editor(post);
    change("正文", "待校验正文");
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() =>
      expect(mocks.toast.error).toHaveBeenCalledWith("字段校验失败"),
    );
    expect(storedDrafts()[0].value.pendingSubmission).toBeNull();
    change("正文", "修正后的正文");
    mocks.update.mockResolvedValueOnce(ack());
    fireEvent.click(await screen.findByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
    const firstRequest = mocks.update.mock.calls[0][1] as FormData;
    const corrected = mocks.update.mock.calls[1][1] as FormData;
    expect(corrected.get("request_id")).not.toBe(
      firstRequest.get("request_id"),
    );
    expect(corrected.get("content_markdown")).toBe("修正后的正文");
  });

  it("does not delete a recovered source when its original tab has continued editing", async () => {
    const firstEditor = await editor(post);
    change("正文", "最初的本机草稿");
    flush();
    firstEditor.unmount();
    await editor(post);
    fireEvent.click(
      await screen.findByRole("button", { name: "恢复本地草稿" }),
    );
    const source = storedDrafts().find(
      (entry) => entry.value.sources.length === 0,
    )!;
    localStorage.setItem(
      source.key,
      JSON.stringify({
        ...source.value,
        storageRevision: crypto.randomUUID(),
        values: { ...source.value.values, content: "原标签页后续输入" },
      }),
    );
    change("正文", "当前标签页内容");
    mocks.update.mockResolvedValueOnce(ack());
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin"));
    expect(storedDrafts()).toHaveLength(1);
    expect(storedDrafts()[0].value.values.content).toBe("原标签页后续输入");
  });

  it.each(["create", "update"] as const)(
    "continues %s typing automatically after a same-document route remount and consumes the handoff once",
    async (operation) => {
      const { view, savedPost } = await acknowledgedContinuation(
        operation === "update" ? post : undefined,
      );
      // Capture text typed even after receipt handling, before the RSC tree swaps.
      change("正文", "回执之后仍在继续输入");
      view.unmount();
      const remounted = await editor(savedPost);
      expect(screen.queryByRole("button", { name: "恢复本地草稿" })).toBeNull();
      expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
        "回执之后仍在继续输入",
      );
      expect(
        screen.getByRole("button", { name: "更新" }).matches(":disabled"),
      ).toBe(false);
      expect(
        storedDrafts().some(
          (entry) =>
            entry.value.values.content === "回执之后仍在继续输入" &&
            entry.value.baseVersion === nextVersion,
        ),
      ).toBe(true);
      remounted.unmount();
      await editor(savedPost);
      expect(screen.getByRole("button", { name: "恢复本地草稿" })).toBeTruthy();
    },
  );

  it("requires recovery after a real pagehide/reload even when the test reuses its document", async () => {
    const { view, savedPost } = await acknowledgedContinuation();
    fireEvent(window, new Event("pagehide"));
    view.unmount();
    await editor(savedPost);
    expect(screen.getByRole("button", { name: "恢复本地草稿" })).toBeTruthy();
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "已提交快照",
    );
    fireEvent.click(screen.getByRole("button", { name: "恢复本地草稿" }));
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "保存期间的续写",
    );
  });

  it("does not automatically hand off to a newer server version", async () => {
    const { view, savedPost } = await acknowledgedContinuation();
    view.unmount();
    await editor({
      ...savedPost,
      content_version: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      content_markdown: "其他设备的新内容",
    });
    expect(screen.getByText(/服务器文章已更新/)).toBeTruthy();
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "其他设备的新内容",
    );
    expect(screen.getByRole("button", { name: "恢复本地草稿" })).toBeTruthy();
  });

  it("does not apply a continuation to another article or retain it after that navigation", async () => {
    const { view, savedPost } = await acknowledgedContinuation();
    view.unmount();
    const other = await editor({
      ...savedPost,
      id: "22222222-2222-4222-8222-222222222222",
      content_markdown: "另一篇文章",
    });
    expect(screen.queryByRole("button", { name: "恢复本地草稿" })).toBeNull();
    expect((screen.getByLabelText("正文") as HTMLTextAreaElement).value).toBe(
      "另一篇文章",
    );
    other.unmount();
    await editor(savedPost);
    expect(screen.getByRole("button", { name: "恢复本地草稿" })).toBeTruthy();
  });

  it("clears the automatic handoff when the author explicitly leaves the editor", async () => {
    const { view, savedPost } = await acknowledgedContinuation();
    vi.mocked(window.confirm).mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(mocks.push).toHaveBeenCalledWith("/admin");
    view.unmount();
    await editor(savedPost);
    expect(screen.getByRole("button", { name: "恢复本地草稿" })).toBeTruthy();
  });
});

it("lets the author remove missing tags and submit corrected content as a fresh operation", async () => {
  const tag = {
    id: "22222222-2222-4222-8222-222222222222",
    name: "已删除标签",
    slug: "removed",
    created_at: "2026-12-05",
  };
  mocks.create.mockResolvedValueOnce({
    success: false,
    code: "TAG_SELECTION_INVALID",
    invalidTagIds: [tag.id],
    error: "标签失效",
  });
  render(createElement(PostEditor, { allTags: [tag] }));
  await act(async () => {});
  change("标题", "草稿");
  change("正文", "初稿");
  fireEvent.click(screen.getByRole("button", { name: tag.name }));
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  fireEvent.click(await screen.findByRole("button", { name: "移除失效标签" }));
  expect(storedDrafts(null)[0].value.pendingSubmission).toBeNull();
  change("正文", "更正后的内容");
  mocks.create.mockResolvedValueOnce(ack());
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin"));
  const [original, corrected] = mocks.create.mock.calls.map(
    ([data]) => data as FormData,
  );
  expect(corrected.get("request_id")).not.toBe(original.get("request_id"));
  expect(corrected.get("tags")).toBeNull();
  expect(corrected.get("content_markdown")).toBe("更正后的内容");
});

it("retains a replayed creation after deletion and allows a new draft", async () => {
  mocks.create.mockResolvedValueOnce({ ...ack(), replayed: true });
  mocks.readLatest.mockResolvedValueOnce({
    success: false,
    code: "POST_NOT_FOUND",
    error: "文章消失",
  });
  await editor();
  change("标题", "本地副本");
  change("正文", "仅存副本");
  change("状态", "published");
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  await screen.findByText(/服务器文章已不存在/);
  expect(mocks.push).not.toHaveBeenCalled();
  expect(storedDraftText(null)).toContain("仅存副本");
  fireEvent.click(screen.getByRole("button", { name: "转为独立新草稿" }));
  expect((screen.getByLabelText("状态") as HTMLSelectElement).value).toBe(
    "draft",
  );
  mocks.create.mockResolvedValueOnce(ack());
  fireEvent.click(screen.getByRole("button", { name: "创建" }));
  await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin"));
  const [original, copy] = mocks.create.mock.calls.map(
    ([data]) => data as FormData,
  );
  expect(copy.get("request_id")).not.toBe(original.get("request_id"));
  expect(copy.get("content_markdown")).toBe("仅存副本");
  expect(copy.get("status")).toBe("draft");
});

it("requires a review if the article changed after a replayed update", async () => {
  mocks.update.mockResolvedValueOnce({ ...ack(), replayed: true });
  mocks.readLatest.mockResolvedValueOnce({
    success: true,
    post: { ...post, content_markdown: "较新的正文" },
  });
  await editor(post);
  change("正文", "重放前的正文");
  fireEvent.click(screen.getByRole("button", { name: "更新" }));
  await screen.findByText("较新的正文");
  expect(storedDraftText()).toContain("重放前的正文");
  expect(mocks.push).not.toHaveBeenCalled();
});

it("checks the version at the time of deletion without clearing a stale local draft", async () => {
  mocks.remove.mockResolvedValueOnce({
    success: false,
    code: "POST_CONFLICT",
    error: "版本已变化",
  });
  await editor(post);
  change("正文", "删除前的副本");
  fireEvent.click(screen.getByRole("button", { name: "删除文章" }));
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  await screen.findByRole("region", { name: "核对文章冲突" });
  expect(mocks.remove).toHaveBeenCalledWith(post.id, post.content_version);
  expect(storedDraftText()).toContain("删除前的副本");
  expect(mocks.push).not.toHaveBeenCalled();
});

it("does not accumulate hidden copies when reopening an unchanged local draft", async () => {
  const original = await editor();
  change("标题", "大草稿");
  change("正文", "文".repeat(50000));
  original.unmount();
  for (let run = 0; run < 6; run++) {
    const view = await editor();
    fireEvent.click(
      await screen.findByRole("button", { name: "恢复本地草稿" }),
    );
    view.unmount();
  }
  expect(storedDrafts(null)).toHaveLength(1);
  expect(storedDrafts(null)[0].value.values.content.length).toBe(50000);
});

it("forks a restored copy immediately when the source tab resumes writing", async () => {
  const initial = await editor(post);
  change("正文", "原始本地正文");
  initial.unmount();
  const [source] = storedDrafts();
  const view = await editor(post);
  fireEvent.click(await screen.findByRole("button", { name: "恢复本地草稿" }));
  expect(storedDrafts()).toHaveLength(1);
  const more = JSON.stringify({
    ...source.value,
    storageRevision: crypto.randomUUID(),
    values: { ...source.value.values, content: "另一窗口的修改" },
  });
  localStorage.setItem(source.key, more);
  fireEvent(
    window,
    new StorageEvent("storage", {
      key: source.key,
      oldValue: source.raw,
      newValue: more,
      storageArea: localStorage,
    }),
  );
  expect(
    storedDrafts()
      .map((d) => d.value.values.content)
      .sort(),
  ).toEqual(["原始本地正文", "另一窗口的修改"].sort());
  view.unmount();
  await editor(post);
  expect(
    (screen.getByLabelText("选择要恢复的草稿") as HTMLSelectElement).options,
  ).toHaveLength(2);
});

it("restores schedule-only edits and retries the submitted instant before a later change", async () => {
  const scheduled = {
    ...post,
    status: "scheduled" as const,
    published_at: "2099-04-15T12:00:00Z",
  };
  const first = await editor(scheduled);
  expect(screen.getByText(/未配置 CRON_SECRET/)).toBeTruthy();
  change("计划发布时间", "2099-04-18T14:30");
  flush();
  first.unmount();
  await editor(scheduled);
  fireEvent.click(await screen.findByRole("button", { name: "恢复本地草稿" }));
  expect(
    (screen.getByLabelText("计划发布时间") as HTMLInputElement).value,
  ).toBe("2099-04-18T14:30");
  mocks.update.mockRejectedValueOnce(new Error("lost response"));
  fireEvent.click(await screen.findByRole("button", { name: "更新" }));
  await waitFor(() => expect(mocks.update).toHaveBeenCalledOnce());
  const sent = mocks.update.mock.calls[0][1];
  expect(sent.get("status")).toBe("scheduled");
  expect(sent.get("published_at")).toBe(
    new Date("2099-04-18T14:30").toISOString(),
  );
  change("计划发布时间", "2099-05-03T19:45");
  mocks.update.mockResolvedValueOnce(ack());
  fireEvent.click(await screen.findByRole("button", { name: "更新" }));
  await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
  expect([...mocks.update.mock.calls[1][1].entries()]).toEqual([
    ...sent.entries(),
  ]);
  expect(mocks.push).not.toHaveBeenCalled();
  mocks.update.mockResolvedValueOnce(ack());
  fireEvent.click(await screen.findByRole("button", { name: "更新" }));
  await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(3));
  await screen.findByRole("button", { name: "更新" });
  const next = mocks.update.mock.calls[2][1];
  expect(next.get("published_at")).toBe(
    new Date("2099-05-03T19:45").toISOString(),
  );
  expect(next.get("expected_version")).toBe(nextVersion);
});
