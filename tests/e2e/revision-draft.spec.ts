import { randomUUID } from "node:crypto";
import { test, expect, type Page } from "./fixtures";

const editor = (page: Page) =>
  page.locator(".rich-editor-content[contenteditable=true]");

test("restore a past revision after a lost response without changing the open editor", async ({
  page,
}) => {
  await page.goto("/auth/login?next=/admin/posts/new");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  const oldTitle = `修订 ${randomUUID()}`;
  await expect(editor(page)).toBeVisible();
  await page.getByLabel("标题", { exact: true }).fill(oldTitle);
  await page.getByLabel("摘要", { exact: true }).fill("旧摘要");
  await editor(page).fill("原始正文");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  const open = async (title: string) =>
    page
      .getByRole("row")
      .filter({ hasText: title })
      .getByRole("link", { name: "编辑", exact: true })
      .click();
  await open(oldTitle);
  await expect(editor(page)).toContainText("原始正文");
  const current = `当前 ${randomUUID()}`;
  await page.getByLabel("标题", { exact: true }).fill(current);
  await editor(page).fill("第二版正文");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await open(current);
  await expect(editor(page)).toContainText("第二版正文");
  await editor(page).fill("未保存，必须保留");
  await page.getByRole("button", { name: /修订历史/ }).click();
  await page.getByRole("button").filter({ hasText: oldTitle }).click();
  const panel = page.getByRole("dialog", { name: "核对修订" });
  await expect(panel).toContainText("原始正文");
  await expect(panel).toContainText("第二版正文");
  await expect(panel).not.toContainText("未保存，必须保留");
  const requests: string[] = [];
  await page.route("**/api/admin/revisions", async (route) => {
    const input = route.request().postDataJSON();
    requests.push(input.requestId);
    if (requests.length === 1) {
      await route.fetch();
      return route.abort("failed");
    }
    return route.continue();
  });
  await panel.getByRole("button", { name: "恢复为新草稿" }).click();
  await panel.getByRole("button", { name: "重试创建草稿" }).click();
  const link = panel.getByRole("link", { name: "在新标签页打开草稿" });
  await expect(link).toBeVisible();
  expect(requests).toEqual([requests[0], requests[0]]);
  const draft = await page.context().newPage();
  await draft.goto((await link.getAttribute("href"))!);
  await expect(editor(draft)).toContainText("原始正文");
  await expect(draft.getByLabel("标题", { exact: true })).toHaveValue(oldTitle);
  await expect(draft.getByLabel("摘要", { exact: true })).toHaveValue("旧摘要");
  await expect(draft.getByLabel("状态", { exact: true })).toHaveValue("draft");
  await draft.close();
  await page.keyboard.press("Escape");
  await expect(editor(page)).toContainText("未保存，必须保留");
});
