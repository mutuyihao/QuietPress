// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MigrationManager } from "@/components/migration-manager";
import type {
  MigrationPreview,
  QuietPressExportV1,
} from "@/lib/migration/types";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));
vi.mock("@/components/ui/lazy-toast", () => ({ toast: mocks.toast }));
const storageKey = "quietpress_migration_pending_v1";
const packageData: QuietPressExportV1 = {
  meta: {
    app: "quietpress",
    version: 1,
    exported_at: "2026-12-05T00:00:00Z",
    source_url: null,
    counts: { posts: 1, tags: 0, media: 1 },
  },
  settings: null,
  tags: [],
  posts: [
    {
      title: "导入文章",
      slug: "imported",
      excerpt: null,
      content_markdown: "原始正文",
      cover_image_url: null,
      status: "draft",
      seo_title: null,
      seo_description: null,
      canonical_url: null,
      noindex: false,
      reading_time_minutes: 1,
      views_count: 0,
      published_at: null,
      created_at: null,
      updated_at: null,
      tag_slugs: [],
    },
  ],
  media: [
    {
      url: "https://source.example/image.png",
      source: "post_content",
      post_slug: "imported",
      path: null,
      name: null,
      size: null,
      content_type: null,
      last_modified: null,
    },
  ],
};
const preview: MigrationPreview = {
  meta: packageData.meta,
  summary: {
    posts: 1,
    tags: 0,
    media: 1,
    settings: false,
    invalidMediaUrls: 0,
  },
  conflicts: {
    posts: [
      {
        slug: "imported",
        importedTitle: "导入文章",
        existingTitle: "现有文章",
      },
    ],
    tags: [],
  },
  warnings: [],
};
const result = {
  database: { posts_duplicated: 1 },
  media: { uploaded: [], failed: [], skipped: [] },
};
function success(data: unknown) {
  return Response.json({ ok: true, data });
}
function failure(code: string, status = 503) {
  return Response.json(
    { ok: false, error: { code, message: code } },
    { status },
  );
}
function requests() {
  return mocks.fetch.mock.calls.filter(
    ([url]) => url === "/api/admin/migration/import",
  );
}
function originalRequest(index = 0) {
  return JSON.parse(requests()[index][1].body as string);
}
async function manager() {
  const view = render(createElement(MigrationManager));
  await act(async () => {});
  return view;
}
async function selectPackage() {
  const file = new File([JSON.stringify(packageData)], "source.json", {
    type: "application/json",
  });
  Object.defineProperty(file, "text", {
    value: async () => JSON.stringify(packageData),
  });
  fireEvent.change(screen.getByLabelText("迁移包 JSON 文件"), {
    target: { files: [file] },
  });
  await screen.findByRole("button", { name: "确认并执行导入" });
}
async function chooseDuplicate() {
  const trigger = screen.getByRole("combobox", {
    name: "文章 imported 的导入方式",
  });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "另存为副本" }));
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  vi.stubGlobal("fetch", mocks.fetch);
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  mocks.fetch.mockImplementation(async (url) => {
    if (url === "/api/admin/migration/preview") return success(preview);
    throw new Error("网络响应丢失");
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("migration import operation recovery", () => {
  it("persists a complete duplicate import before sending and retries identical options after an unknown failure", async () => {
    await manager();
    await selectPackage();
    await chooseDuplicate();
    let persistedBeforeSend = false;
    mocks.fetch.mockImplementation(async (url, init) => {
      if (url === "/api/admin/migration/preview") return success(preview);
      persistedBeforeSend =
        JSON.stringify(
          JSON.parse(sessionStorage.getItem(storageKey)!).request,
        ) === init.body;
      throw new Error("网络响应丢失");
    });
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    await screen.findByRole("button", { name: "继续核对并重试" });
    expect(persistedBeforeSend).toBe(true);
    expect(originalRequest().options.postActions.imported).toBe("duplicate");
    expect(originalRequest().operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(
      (screen.getByLabelText("迁移包 JSON 文件") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("combobox", {
          name: "文章 imported 的导入方式",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    const mediaCheckbox = screen.getByRole("checkbox", {
      name: /重拉并上传媒体/,
    });
    expect((mediaCheckbox as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(mediaCheckbox);
    expect(screen.queryByRole("button", { name: "开始新的导入" })).toBeNull();
    mocks.fetch.mockResolvedValueOnce(
      success({
        result: {
          ...result,
          operationId: originalRequest().operationId,
          replayed: true,
        },
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "继续核对并重试" }));
    await screen.findByText(/已确认先前导入，无需再次导入/);
    expect(requests()[1][1].body).toBe(requests()[0][1].body);
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    const confirmedButton = await screen.findByRole("button", {
      name: "导入已确认",
    });
    expect((confirmedButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(confirmedButton);
    expect(requests()).toHaveLength(2);
  });

  it("recovers the exact pending operation after reload without automatically sending it", async () => {
    const view = await manager();
    await selectPackage();
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    await screen.findByRole("button", { name: "继续核对并重试" });
    const body = requests()[0][1].body;
    view.unmount();
    await manager();
    expect(requests()).toHaveLength(1);
    expect(
      (screen.getByLabelText("本次导入操作 ID") as HTMLInputElement).value,
    ).toBe(originalRequest().operationId);
    mocks.fetch.mockResolvedValueOnce(
      success({ result: { ...result, replayed: true } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "继续核对并重试" }));
    await screen.findByText(/已确认先前导入，无需再次导入/);
    expect(requests()[1][1].body).toBe(body);
  });

  it("allows a fresh operation only after a definitive rollback and an explicit new-import action", async () => {
    await manager();
    await selectPackage();
    mocks.fetch.mockResolvedValueOnce(
      failure("MIGRATION_IMPORT_REJECTED", 400),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    const newImport = await screen.findByRole("button", {
      name: "开始新的导入",
    });
    await waitFor(() =>
      expect((newImport as HTMLButtonElement).disabled).toBe(false),
    );
    expect(
      (screen.getByLabelText("迁移包 JSON 文件") as HTMLInputElement).disabled,
    ).toBe(true);
    const previous = originalRequest().operationId;
    fireEvent.click(newImport);
    await waitFor(() =>
      expect(
        (screen.getByLabelText("迁移包 JSON 文件") as HTMLInputElement)
          .disabled,
      ).toBe(false),
    );
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    await selectPackage();
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    await screen.findByRole("button", { name: "继续核对并重试" });
    expect(originalRequest(1).operationId).not.toBe(previous);
  });

  it.each([
    "MIGRATION_IMPORT_UNCERTAIN",
    "MIGRATION_IMPORT_CLEANUP_FAILED",
    "IMPORT_REQUEST_REUSED",
  ])("retains and locks the operation for %s", async (code) => {
    await manager();
    await selectPackage();
    mocks.fetch.mockResolvedValueOnce(
      failure(code, code === "IMPORT_REQUEST_REUSED" ? 409 : 500),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    await screen.findByRole("button", { name: "继续核对并重试" });
    expect(
      JSON.parse(sessionStorage.getItem(storageKey)!).request.operationId,
    ).toBe(originalRequest().operationId);
    expect(screen.queryByRole("button", { name: "开始新的导入" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "下载本次导入信息" }),
    ).toBeTruthy();
  });

  it("warns when persistence exceeds quota while keeping the exact request in memory", async () => {
    await manager();
    await selectPackage();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    await screen.findByRole("button", { name: "继续核对并重试" });
    expect(screen.getByText(/目前仅本页保留原请求/)).toBeTruthy();
    expect(screen.getByText(/刷新或关闭页面后不能保证恢复/)).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "下载本次导入信息" }),
    ).toBeTruthy();
    mocks.fetch.mockResolvedValueOnce(
      success({ result: { ...result, replayed: true } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "继续核对并重试" }));
    await screen.findByText(/已确认先前导入，无需再次导入/);
    expect(requests()[1][1].body).toBe(requests()[0][1].body);
  });

  it("keeps unreadable recovery data available for inspection and blocks a replacement operation", async () => {
    sessionStorage.setItem(storageKey, "{ damaged pending request");
    await manager();
    expect(
      screen.getByRole("region", { name: "导入恢复记录异常" }),
    ).toBeTruthy();
    expect(
      (screen.getByLabelText("迁移包 JSON 文件") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "开始新的导入" })).toBeNull();
    expect(sessionStorage.getItem(storageKey)).toBe(
      "{ damaged pending request",
    );
    expect(requests()).toHaveLength(0);
  });

  it("retains the cleanup warning after confirming an already committed import", async () => {
    await manager();
    await selectPackage();
    mocks.fetch.mockResolvedValueOnce(
      failure("MIGRATION_IMPORT_CLEANUP_FAILED", 500),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    await screen.findByRole("button", { name: "继续核对并重试" });
    mocks.fetch.mockResolvedValueOnce(
      success({ result: { ...result, replayed: true } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "继续核对并重试" }));
    await screen.findByText(/内容导入已确认。先前报告的媒体清理失败仍需/);
    expect(requests()[1][1].body).toBe(requests()[0][1].body);
    expect(sessionStorage.getItem(storageKey)).toBeNull();
  });

  it("does not discard the operation when a successful HTTP response lacks a complete receipt", async () => {
    await manager();
    await selectPackage();
    mocks.fetch.mockResolvedValueOnce(
      success({ result: { database: { posts_created: 1 } } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "确认并执行导入" }));
    await screen.findByRole("button", { name: "继续核对并重试" });
    expect(
      screen.getByText("未收到完整导入回执，请继续核对原操作。"),
    ).toBeTruthy();
    expect(
      JSON.parse(sessionStorage.getItem(storageKey)!).request.operationId,
    ).toBe(originalRequest().operationId);
    expect(screen.queryByRole("button", { name: "开始新的导入" })).toBeNull();
  });
});
