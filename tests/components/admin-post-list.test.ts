// @vitest-environment jsdom
import { createElement, type ComponentProps } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminPostList } from "@/components/admin-post-list";
import type { PostSummary } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  refresh: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  toast: { error: vi.fn(), success: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: ComponentProps<"a">) =>
    createElement("a", props, children),
}));
vi.mock("@/lib/actions", () => ({
  batchUpdatePosts: mocks.update,
  batchDeletePosts: mocks.remove,
}));
vi.mock("@/components/ui/lazy-toast", () => ({ toast: mocks.toast }));
vi.mock("@/lib/blog-utils", () => ({ formatDate: () => "2026-12-05" }));

function post(id: string, title: string): PostSummary {
  return {
    id,
    title,
    slug: id,
    excerpt: null,
    status: "draft",
    content_version: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    reading_time_minutes: 1,
    views_count: 0,
    published_at: null,
    created_at: "2026-12-05T00:00:00.000Z",
    updated_at: "2026-12-05T00:00:00.000Z",
    tags: [],
  };
}

const counts = {
  all: 151,
  published: 60,
  draft: 70,
  scheduled: 11,
  archived: 10,
};
const first = post("first", "第一页文章");
const second = post("second", "第二页文章");
function list(props: Partial<ComponentProps<typeof AdminPostList>> = {}) {
  return createElement(AdminPostList, {
    posts: [first],
    query: "",
    status: "all",
    counts,
    ...props,
  });
}
function linkUrl(name: RegExp | string) {
  return new URL(
    screen.getByRole("link", { name }).getAttribute("href")!,
    "https://quietpress.test",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.update.mockResolvedValue({ success: true, count: 1, skipped: [] });
  mocks.remove.mockResolvedValue({ success: true, count: 1, skipped: [] });
});
afterEach(cleanup);

describe("server-filtered admin articles", () => {
  it("shows server results and global matching counts without filtering the current page again", () => {
    render(list({ query: "正文中的关键词" }));
    expect(screen.getByText(first.title)).toBeTruthy();
    expect(screen.getByRole("link", { name: "全部 151" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "草稿 70" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "已计划 11" })).toBeTruthy();
  });

  it("submits a GET search with the current status and no stale page parameter", () => {
    render(list({ query: "旧词", status: "draft" }));
    fireEvent.click(
      screen.getByRole("button", { name: `选择文章：${first.title}` }),
    );
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "新的关键词 & 标签" },
    });
    // Typing does not silently turn the server result into a page-only search.
    expect(screen.getByText(first.title)).toBeTruthy();
    const form = screen.getByRole("form", {
      name: "搜索文章",
    }) as HTMLFormElement;
    expect(form.getAttribute("action")).toBe("/admin");
    expect(form.method).toBe("get");
    expect(Object.fromEntries(new FormData(form))).toEqual({
      q: "新的关键词 & 标签",
      status: "draft",
    });
    fireEvent.submit(form);
    expect(screen.queryByText("已选 1 篇")).toBeNull();
  });

  it("preserves the committed search when changing status and resynchronizes the search field", () => {
    const view = render(list({ query: "标签 & 内容", status: "draft" }));
    const scheduled = linkUrl("已计划 11");
    expect(scheduled.pathname).toBe("/admin");
    expect(Object.fromEntries(scheduled.searchParams)).toEqual({
      q: "标签 & 内容",
      status: "scheduled",
    });
    expect(Object.fromEntries(linkUrl("全部 151").searchParams)).toEqual({
      q: "标签 & 内容",
    });
    view.rerender(list({ query: "新查询", status: "scheduled", posts: [] }));
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe(
      "新查询",
    );
    expect(linkUrl("清除搜索条件").searchParams.get("status")).toBe(
      "scheduled",
    );
    expect(linkUrl("清除搜索条件").searchParams.has("q")).toBe(false);
  });

  it("clears selections across pages and only sends the currently visible selection", async () => {
    const view = render(list());
    fireEvent.click(screen.getByRole("button", { name: "全选文章" }));
    expect(screen.getByText("已选 1 篇")).toBeTruthy();
    view.rerender(list({ posts: [second] }));
    expect(screen.queryByText("已选 1 篇")).toBeNull();
    view.rerender(list());
    expect(screen.queryByText("已选 1 篇")).toBeNull();
    view.rerender(list({ posts: [second] }));
    fireEvent.click(screen.getByRole("button", { name: "全选文章" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "批量发布" }));
    });
    expect(mocks.update).toHaveBeenCalledWith(
      [{ id: second.id, expectedVersion: second.content_version }],
      "published",
    );
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("clears a superseded selection and explains the specific conflict on submit", async () => {
    const view = render(list());
    fireEvent.click(screen.getByRole("button", { name: "全选文章" }));
    view.rerender(
      list({
        posts: [
          { ...first, content_version: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
        ],
      }),
    );
    expect(screen.queryByText("已选 1 篇")).toBeNull();
    mocks.update.mockResolvedValueOnce({
      success: true,
      count: 0,
      skipped: [{ id: first.id, outcome: "conflict" }],
    });
    fireEvent.click(screen.getByRole("button", { name: "全选文章" }));
    fireEvent.click(screen.getByRole("button", { name: "批量发布" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(first.title);
    expect(alert.textContent).toContain("内容已变化");
  });
  it("restores an optimistically removed row when a status change fails", async () => {
    let finish!: (result: { success: false; error: string }) => void;
    mocks.update.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    render(list({ status: "draft" }));
    fireEvent.click(screen.getByRole("button", { name: "全选文章" }));
    fireEvent.click(screen.getByRole("button", { name: "批量发布" }));
    await waitFor(() => expect(screen.queryByText(first.title)).toBeNull());
    // Counts remain authoritative server totals during the pending mutation.
    expect(screen.getByRole("link", { name: "草稿 70" })).toBeTruthy();
    await act(async () => {
      finish({ success: false, error: "保存失败" });
    });
    expect(screen.getByText(first.title)).toBeTruthy();
    expect(mocks.toast.error).toHaveBeenCalledWith("保存失败");
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });
});
