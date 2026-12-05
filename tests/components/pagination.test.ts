// @vitest-environment jsdom
import { createElement, type ComponentProps } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Pagination } from "@/components/pagination";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: ComponentProps<"a">) =>
    createElement("a", props, children),
}));
afterEach(cleanup);

function href(name: string) {
  return screen.getByRole("link", { name }).getAttribute("href")!;
}

describe("pagination filter preservation", () => {
  it("preserves query/status on every page and removes only the page parameter on page one", () => {
    render(
      createElement(Pagination, {
        currentPage: 2,
        totalPages: 4,
        basePath: "/admin/",
        query: { q: "中文 & 标签", status: "draft", page: "99" },
      }),
    );
    const first = new URL(href("1"), "https://quietpress.test");
    expect(first.pathname).toBe("/admin");
    expect(Object.fromEntries(first.searchParams)).toEqual({
      q: "中文 & 标签",
      status: "draft",
    });
    expect(href("上一页")).toBe(href("1"));
    const next = new URL(href("下一页"), "https://quietpress.test");
    expect(Object.fromEntries(next.searchParams)).toEqual({
      q: "中文 & 标签",
      status: "draft",
      page: "3",
    });
    expect(
      screen.getByRole("link", { name: "2" }).getAttribute("aria-current"),
    ).toBe("page");
  });

  it("retains existing public path pagination URLs when no query is provided", () => {
    render(
      createElement(Pagination, {
        currentPage: 2,
        totalPages: 3,
        basePath: "/",
        mode: "path",
      }),
    );
    expect(href("1")).toBe("/");
    expect(href("2")).toBe("/page/2");
    expect(href("下一页")).toBe("/page/3");
  });

  it("supports a custom query parameter without dropping other filters", () => {
    render(
      createElement(Pagination, {
        currentPage: 2,
        totalPages: 3,
        basePath: "/archive",
        queryParam: "p",
        query: { tag: "技术", p: "9" },
      }),
    );
    expect(
      Object.fromEntries(
        new URL(href("1"), "https://quietpress.test").searchParams,
      ),
    ).toEqual({ tag: "技术" });
    expect(
      Object.fromEntries(
        new URL(href("3"), "https://quietpress.test").searchParams,
      ),
    ).toEqual({ tag: "技术", p: "3" });
  });
});
