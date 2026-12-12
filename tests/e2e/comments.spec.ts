import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";

test("a reader submits a comment and the administrator approves it before publication", async ({
  page,
}) => {
  const content = `审核流程 A & B < 3 ${randomUUID()}`;
  await page.goto("/posts/e2e-comments");
  await page.getByRole("button", { name: "写评论", exact: true }).click();
  await page.getByLabel("你的名字", { exact: true }).fill("E2E moderation");
  await page.getByLabel("评论内容", { exact: true }).fill(content);
  await page.getByRole("button", { name: "发表评论", exact: true }).click();
  await expect(
    page.getByText("评论已提交，等待审核后显示。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(content, { exact: true })).toHaveCount(0);
  await page.goto("/auth/login?next=/admin/comments");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/comments$/);
  await page
    .locator(".admin-panel")
    .filter({ hasText: content })
    .getByRole("button", { name: "通过", exact: true })
    .click();
  await expect(page.getByText(content, { exact: true })).toHaveCount(0);
  await page.goto("/posts/e2e-comments");
  await expect(page.getByText(content, { exact: true })).toBeVisible();
  // Return the shared fixture's approved count to 110 for pagination contracts.
  await page.goto("/admin/comments");
  await page.getByRole("tab", { name: "已通过", exact: true }).click();
  await page
    .locator(".admin-panel")
    .filter({ hasText: content })
    .getByRole("button", { name: "标为垃圾", exact: true })
    .click();
  await expect(page.getByText(content, { exact: true })).toHaveCount(0);
});
