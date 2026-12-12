import { randomUUID } from "node:crypto";
import { test, expect } from "./fixtures";

test("the editor warns on invalid covers, excludes noindex posts, and refreshes renamed tags", async ({
  page,
  browser,
}) => {
  const slug = "qa" + randomUUID().slice(0, 8);
  const original = slug + "old",
    updated = slug + "new";
  await page.goto("/auth/login?next=/admin/tags");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await page.getByPlaceholder("新标签名称").fill(original);
  await page.getByRole("button", { name: "创建标签" }).click();
  await expect(page.getByText("#" + original, { exact: true })).toBeVisible();
  await page.goto("/admin/posts/new");
  const body = page.locator(".rich-editor-content[contenteditable=true]");
  await expect(body).toBeVisible();
  await page.getByLabel("标题", { exact: true }).fill(slug);
  await body.fill("Reader contract test");
  await page.getByRole("button", { name: original, exact: true }).click();
  await page.getByLabel("状态", { exact: true }).selectOption("published");
  const cover = page.getByLabel("封面图片 URL");
  await cover.fill("https://example.com/image.jpg");
  await expect(cover).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText(/本站暂不支持这个封面地址/)).toBeVisible();
  await page.getByRole("button", { name: "清除", exact: true }).click();
  await page.getByRole("button", { name: "展开", exact: true }).click();
  await page.getByLabel("禁止搜索引擎索引").check();
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  const reader = await browser.newPage();
  try {
    const path = new URL("/posts/" + slug, page.url()).href;
    await reader.goto(path);
    const tagLink = reader.locator("article header a[href^='/tags/']").first();
    await expect(tagLink).toHaveAttribute("href", "/tags/" + original);
    await expect(
      reader.locator("meta[name='robots'][content*='noindex']").first(),
    ).toBeAttached();
    const sitemap = await (
      await reader.request.get(new URL("/sitemap.xml", page.url()).href)
    ).text();
    expect(sitemap).toContain("/posts/e2e-comments");
    expect(sitemap).not.toContain("/posts/" + slug);
    await page.goto("/admin/tags");
    const row = page.getByRole("row").filter({ hasText: original });
    await row.getByRole("button", { name: "编辑", exact: true }).click();
    await page.locator("tr input").fill(updated);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByText("#" + updated, { exact: true })).toBeVisible();
    await reader.reload();
    await expect(tagLink).toHaveAttribute("href", "/tags/" + updated);
  } finally {
    await reader.close();
  }
});
