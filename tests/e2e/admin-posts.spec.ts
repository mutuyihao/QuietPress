import { expect, test } from "./fixtures";

test("author search, status totals and ranking cover all pages", async ({
  page,
}) => {
  await page.goto("/auth/login?next=%2Fadmin");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  expect(await page.content()).not.toContain("FULL_BODY_ONLY_IN_DETAILS_");
  const search = page.getByRole("searchbox", {
    name: "搜索文章标题、摘要或标签",
  });
  await search.fill("cross-page-needle");
  await search.press("Enter");
  await expect(page).toHaveURL(/q=cross-page-needle/);
  await expect(
    page.getByRole("cell", { name: "E2E indexed article 151", exact: true }),
  ).toBeVisible();
  await search.fill("E2E indexed article");
  await search.press("Enter");
  await expect(
    page.getByRole("link", { name: "全部 151", exact: true }),
  ).toBeVisible();
  await page.locator(".admin-tabs").getByRole("link", { name: /草稿/ }).click();
  await expect(page).toHaveURL(/status=draft/);
  await expect(
    page.locator(".admin-tabs").getByRole("link", { name: /草稿/ }),
  ).toContainText("101");
  const pagination = page.getByRole("navigation", { name: "分页导航" });
  await pagination.getByRole("link", { name: "下一页", exact: true }).click();
  await expect(page).toHaveURL(/page=2/);
  expect(new URL(page.url()).searchParams.get("q")).toBe("E2E indexed article");
  expect(new URL(page.url()).searchParams.get("status")).toBe("draft");
  await expect(
    page.getByRole("heading", { name: "E2E indexed article 151", exact: true }),
  ).toBeVisible();
  await pagination.getByRole("link", { name: "下一页", exact: true }).click();
  await expect(page).toHaveURL(/page=3/);
  await expect(
    page.getByRole("cell", { name: "E2E indexed article 101", exact: true }),
  ).toBeVisible();
  await page
    .locator(".admin-tabs")
    .getByRole("link", { name: /已发布/ })
    .click();
  await expect(page).toHaveURL(/status=published/);
  expect(new URL(page.url()).searchParams.has("page")).toBe(false);
  await expect(
    page.locator(".admin-tabs").getByRole("link", { name: /已发布/ }),
  ).toContainText("50");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(search).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "test-results/admin-posts-mobile.png",
    fullPage: false,
  });
});
