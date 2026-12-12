import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "./fixtures";

const body = (page: Page) =>
  page.locator(".rich-editor-content[contenteditable=true]");
async function signIn(page: Page) {
  await page.goto("/auth/login?next=/admin/posts/new");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(body(page)).toBeVisible();
}

test("a lost creation response can be retried without losing continued typing", async ({
  page,
}) => {
  page.on("dialog", (dialog) => dialog.accept());
  await signIn(page);
  const title = `回执丢失 ${randomUUID()}`;
  await page.getByLabel("标题", { exact: true }).fill(title);
  await body(page).fill("已经提交的原始内容");
  let dropped = false;
  await page.route("**/admin/posts/new", async (route) => {
    if (
      !dropped &&
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      await route.fetch();
      dropped = true;
      return route.abort("failed");
    }
    return route.continue();
  });
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect.poll(() => dropped).toBe(true);
  await expect(
    page.getByRole("button", { name: "创建", exact: true }),
  ).toBeEnabled();
  await body(page).fill("响应丢失后继续输入的内容");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/posts\/[0-9a-f-]{36}$/);
  // Next may remount the editor after a retried Server Action invalidates its
  // route. The persisted continuation must still be recoverable in that case.
  const recover = page.getByRole("button", {
    name: "恢复本地草稿",
    exact: true,
  });
  await expect
    .poll(
      async () =>
        (await recover.isVisible()) ||
        (await body(page).allTextContents())
          .join("")
          .includes("响应丢失后继续输入的内容"),
    )
    .toBe(true);
  if (await recover.isVisible()) await recover.click();
  await expect(body(page)).toContainText("响应丢失后继续输入的内容");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  const rows = page.getByRole("row").filter({ hasText: title });
  await expect(rows).toHaveCount(1);
  await rows.getByRole("link", { name: "编辑", exact: true }).click();
  await expect(body(page)).toContainText("响应丢失后继续输入的内容");
});

test("two editors cannot silently overwrite each other", async ({
  page,
  context,
}) => {
  page.on("dialog", (dialog) => dialog.accept());
  await signIn(page);
  const title = `并发版本 ${randomUUID()}`;
  await page.getByLabel("标题", { exact: true }).fill(title);
  await body(page).fill("共同的初始内容");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page
    .getByRole("row")
    .filter({ hasText: title })
    .getByRole("link", { name: "编辑", exact: true })
    .click();
  await expect(body(page)).toContainText("共同的初始内容");
  const editUrl = page.url();
  const other = await context.newPage();
  other.on("dialog", (dialog) => dialog.accept());
  await other.goto(editUrl);
  await expect(body(other)).toContainText("共同的初始内容");
  await body(page).fill("第一个窗口保存的内容");
  await body(other).fill("第二个窗口未保存的内容");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await other.getByRole("button", { name: "更新", exact: true }).click();
  await expect(body(other)).toContainText("第二个窗口未保存的内容");
  await expect(
    other.getByText(/文章已在其他窗口或客户端更新/).first(),
  ).toBeVisible();
  await other
    .getByRole("button", { name: "读取最新服务器版本", exact: true })
    .click();
  await expect(
    other.getByLabel("我已核对服务器版本，保留当前输入继续编辑"),
  ).toBeVisible();
  await other.setViewportSize({ width: 1440, height: 900 });
  await other.screenshot({ path: "test-results/save-conflict-desktop.png" });
  await other.setViewportSize({ width: 390, height: 844 });
  expect(
    await other.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await other.screenshot({ path: "test-results/save-conflict-mobile.png" });
  await page.goto(editUrl);
  await expect(page.locator(".rich-editor-content")).toContainText(
    "第一个窗口保存的内容",
  );
  await other.close();
});

test("a stale batch selection cannot publish a newer draft", async ({
  page,
  context,
  browser,
}) => {
  await signIn(page);
  const title = `旧窗口 ${randomUUID()}`;
  const changedTitle = `新稿 ${randomUUID()}`;
  await page.getByLabel("标题", { exact: true }).fill(title);
  await body(page).fill("最初的草稿");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  const row = page.getByRole("row").filter({ hasText: title });
  const editUrl = await row
    .getByRole("link", { name: "编辑", exact: true })
    .getAttribute("href");
  await page.setViewportSize({ width: 320, height: 812 });
  // The chart resize observer may still be applying the previous viewport.
  await expect
    .poll(() =>
      page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    )
    .toBe(true);
  await expect(
    row.getByRole("link", { name: title, exact: true }),
  ).toBeInViewport();
  await row
    .getByRole("button", { name: "选择文章：" + title, exact: true })
    .click();
  const other = await context.newPage();
  await other.goto(editUrl!);
  await expect(body(other)).toContainText("最初的草稿");
  await other.getByLabel("标题", { exact: true }).fill(changedTitle);
  await body(other).fill("作者尚未确认的新正文");
  await other.getByRole("button", { name: "更新", exact: true }).click();
  await expect(other).toHaveURL(/\/admin$/);
  await other.close();
  await expect(row).toBeVisible();
  await page.getByRole("button", { name: "批量发布", exact: true }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: title }),
  ).toContainText("内容已变化");
  await expect(
    page.getByRole("row").filter({ hasText: changedTitle }),
  ).toContainText("草稿");
  const reader = await browser.newPage();
  try {
    await reader.goto(new URL("/", page.url()).href);
    await expect(reader.locator("main h2").first()).toBeVisible();
    await expect(
      reader.getByRole("heading", { name: changedTitle, exact: true }),
    ).toHaveCount(0);
  } finally {
    await reader.close();
  }
});
