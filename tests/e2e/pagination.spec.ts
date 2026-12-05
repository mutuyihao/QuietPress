import { expect, test, type Page } from "./fixtures";

async function signIn(page: Page, destination: string) {
  await page.goto(`/auth/login?next=${encodeURIComponent(destination)}`);
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${destination}$`));
}

test("approved comments beyond the first hundred are reachable and changing status resets the page", async ({
  page,
}) => {
  await signIn(page, "/admin/comments");
  await page.getByRole("tab", { name: "已通过", exact: true }).click();
  const comments = page.getByText(/^E2E approved comment \d{3}$/);
  await expect(comments).toHaveCount(25);
  const firstPage = await comments.allTextContents();
  const navigation = page.getByRole("navigation", { name: "评论分页" });
  for (let pageNumber = 2; pageNumber <= 5; pageNumber++) {
    await navigation
      .getByRole("button", { name: "下一页", exact: true })
      .click();
    await expect(navigation).toContainText(
      new RegExp(`第\\s*${pageNumber}\\s*/`),
    );
  }
  await expect(comments).toHaveCount(10);
  const lastPage = await comments.allTextContents();
  expect(lastPage.every((comment) => !firstPage.includes(comment))).toBe(true);
  await expect(
    navigation.getByRole("button", { name: "下一页", exact: true }),
  ).toBeDisabled();
  await page.getByRole("tab", { name: "待审核", exact: true }).click();
  await page.getByRole("tab", { name: "已通过", exact: true }).click();
  await expect(navigation).toContainText(/第\s*1\s*\//);
  await expect(comments).toHaveCount(25);
});

test("media browsing fetches separate pages and calculates usage only on request", async ({
  page,
}) => {
  const usageRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/admin/media?usage=1"))
      usageRequests.push(request.url());
  });
  await signIn(page, "/admin/media");
  const images = page.getByRole("button", {
    name: /^查看图片 fixture-\d{3}\.png$/,
  });
  await expect(images).toHaveCount(24);
  await expect(
    page.getByRole("button", { name: "查看图片 fixture-001.png", exact: true }),
  ).toBeVisible();
  expect(usageRequests).toHaveLength(0);
  const navigation = page.getByRole("navigation", { name: "媒体分页" });
  await navigation.getByRole("button", { name: "下一页", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "查看图片 fixture-025.png", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "查看图片 fixture-001.png", exact: true }),
  ).toHaveCount(0);
  await navigation.getByRole("button", { name: "上一页", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "查看图片 fixture-001.png", exact: true }),
  ).toBeVisible();
  expect(usageRequests).toHaveLength(0);
  await page.getByRole("button", { name: "查看用量", exact: true }).click();
  await expect.poll(() => usageRequests.length).toBe(1);
  await expect(page.getByText(/已用/)).toBeVisible();
});

test("an empty search page still offers continuation and the next page can contain a match", async ({
  page,
}) => {
  await signIn(page, "/admin/media");
  await expect(
    page.getByRole("button", { name: "查看图片 fixture-001.png", exact: true }),
  ).toBeVisible();
  await page.route("**/api/admin/media?**", async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get("q") !== "later-match") return route.continue();
    const files = url.searchParams.has("cursor")
      ? [
          {
            path: "e2e/fixture-065.png",
            name: "later-match.png",
            url: "/media/e2e/fixture-065.png",
            size: 68,
            contentType: "image/png",
            lastModified: null,
          },
        ]
      : [];
    await route.fulfill({
      json: {
        ok: true,
        data: {
          provider: "r2",
          files,
          nextCursor: files.length ? null : "continuation-fixture",
        },
      },
    });
  });
  await page
    .getByRole("searchbox", { name: "搜索文件名或路径" })
    .fill("later-match");
  await expect(
    page.getByText("本页未找到匹配的图片，可继续查找。", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "继续查找", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "查看图片 later-match.png", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "继续查找", exact: true }),
  ).toBeDisabled();
});

test("the editor media picker inserts an image from a later page", async ({
  page,
}) => {
  await signIn(page, "/admin/posts/new");
  await expect(
    page.locator(".rich-editor-content[contenteditable=true]"),
  ).toBeVisible();
  await page.getByRole("button", { name: "媒体库", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "从媒体库插入图片" });
  await expect(
    dialog.getByRole("button", {
      name: "选择图片 fixture-001.png",
      exact: true,
    }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "下一页", exact: true }).click();
  await dialog
    .getByRole("button", { name: "选择图片 fixture-025.png", exact: true })
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.locator('.rich-editor-content img[src$="fixture-025.png"]'),
  ).toBeVisible();
});
