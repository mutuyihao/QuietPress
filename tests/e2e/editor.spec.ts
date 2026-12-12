import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "./fixtures";

async function signIn(page: Page) {
  await page.goto("/auth/login?next=/admin/posts/new");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/posts\/new$/);
  await expect(
    page.locator(".rich-editor-content[contenteditable=true]"),
  ).toBeVisible();
}

const body = (page: Page) =>
  page.locator(".rich-editor-content[contenteditable]");

test("publish, edit, restore a complete draft and explicitly discard another draft", async ({
  page,
}) => {
  page.on("dialog", (dialog) => dialog.accept());
  const title = `编辑恢复 ${randomUUID()}`;
  await signIn(page);
  await page.getByLabel("标题", { exact: true }).fill(title);
  await body(page).fill("已经发布的正文");
  await page.getByLabel("状态", { exact: true }).selectOption("published");
  await page.getByRole("button", { name: "创建", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  const reader = await page.context().newPage();
  await reader.goto("/");
  const originalLink = await reader
    .getByRole("link")
    .filter({
      has: reader.getByRole("heading", { name: title, exact: true }),
    })
    .getAttribute("href");
  expect(originalLink).toBeTruthy();
  await page
    .getByRole("row")
    .filter({ hasText: title })
    .getByRole("link", { name: "编辑", exact: true })
    .click();
  await expect(body(page)).toContainText("已经发布的正文");

  await page.getByLabel("标题", { exact: true }).fill(`${title} 修改`);
  await body(page).fill("刷新也不能丢失的正文");
  await page.getByRole("button", { name: "展开", exact: true }).click();
  await page.getByLabel("SEO 标题", { exact: true }).fill("本机 SEO 标题");
  await page.getByLabel("SEO 描述", { exact: true }).fill("本机 SEO 描述");
  await page
    .getByLabel("Canonical URL", { exact: true })
    .fill("https://example.test/original");
  await page.getByLabel("禁止搜索引擎索引").check();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "恢复本地草稿" }),
  ).toBeVisible();
  await expect(page.getByLabel("标题", { exact: true })).toHaveValue(title);
  await expect(body(page)).toContainText("已经发布的正文");
  await page.getByRole("button", { name: "恢复本地草稿" }).click();
  await expect(body(page)).toContainText("刷新也不能丢失的正文");
  await expect(page.getByLabel("标题", { exact: true })).toHaveValue(
    `${title} 修改`,
  );
  await page.getByRole("button", { name: "展开", exact: true }).click();
  await expect(page.getByLabel("SEO 标题", { exact: true })).toHaveValue(
    "本机 SEO 标题",
  );
  await expect(page.getByLabel("SEO 描述", { exact: true })).toHaveValue(
    "本机 SEO 描述",
  );
  await expect(page.getByLabel("Canonical URL", { exact: true })).toHaveValue(
    "https://example.test/original",
  );
  await expect(page.getByLabel("禁止搜索引擎索引")).toBeChecked();
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);

  await page
    .getByRole("row")
    .filter({ hasText: `${title} 修改` })
    .getByRole("link", { name: "编辑", exact: true })
    .click();
  await expect(body(page)).toContainText("刷新也不能丢失的正文");
  await body(page).fill("这次修改将明确放弃");
  await page.reload();
  await page.getByRole("button", { name: "使用服务器版本" }).click();
  await expect(body(page)).toContainText("刷新也不能丢失的正文");
  await expect(body(page)).not.toContainText("这次修改将明确放弃");
  await page.goto("/");
  await page
    .getByRole("heading", { name: `${title} 修改`, exact: true })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    `${title} 修改`,
  );
  await expect(page.locator("article .prose-editorial")).toContainText(
    "刷新也不能丢失的正文",
  );
  await reader.goto(originalLink!);
  await expect(reader).toHaveURL(page.url());
  await expect(reader.locator("article .prose-editorial")).toContainText(
    "刷新也不能丢失的正文",
  );
  const missing = await reader.goto(`/posts/missing-${randomUUID()}`);
  // Next's streamed notFound response may already have sent HTTP 200 headers.
  // https://nextjs.org/docs/app/api-reference/file-conventions/not-found
  expect([200, 404]).toContain(missing?.status());
  await expect(
    reader.getByRole("heading", { name: "页面没有找到", exact: true }),
  ).toBeVisible();
  await expect(
    reader.locator('meta[name="robots"][content*="noindex"]').first(),
  ).toBeAttached();
  await reader.close();
});

test("typing during creation survives a reload without creating a second article", async ({
  page,
}) => {
  page.on("dialog", (dialog) => dialog.accept());
  const title = `慢保存 ${randomUUID()}`;
  await signIn(page);
  await page.getByLabel("标题", { exact: true }).fill(title);
  await body(page).fill("提交时正文");
  let releaseSave!: () => void;
  const saveGate = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  let intercepted = false;
  await page.route("**/admin/posts/new", async (route) => {
    if (
      route.request().method() === "POST" &&
      route.request().headers()["next-action"]
    ) {
      intercepted = true;
      await saveGate;
    }
    await route.continue();
  });
  try {
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await expect.poll(() => intercepted).toBe(true);
    await body(page).fill("请求期间继续输入的正文");
  } finally {
    releaseSave();
  }
  await expect(page).toHaveURL(/\/admin\/posts\/[0-9a-f-]{36}$/);
  await expect(
    page.getByRole("button", { name: "更新", exact: true }),
  ).toBeEnabled();
  await expect(body(page)).toContainText("请求期间继续输入的正文");
  await page.reload();
  await expect(
    page.getByRole("button", { name: "恢复本地草稿" }),
  ).toBeVisible();
  await expect(body(page)).toContainText("提交时正文");
  await page.getByRole("button", { name: "恢复本地草稿" }).click();
  await expect(body(page)).toContainText("请求期间继续输入的正文");
  await page.getByRole("button", { name: "更新", exact: true }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("row").filter({ hasText: title })).toHaveCount(1);
});

test.describe("scheduled publication", () => {
  test.use({ timezoneId: "Asia/Shanghai" });
  test("schedule, recover a reschedule and cancel without publishing", async ({
    page,
  }) => {
    page.on("dialog", (dialog) => dialog.accept());
    const title = "schedule-" + randomUUID();
    const status = page.getByLabel("状态", { exact: true });
    const date = page.getByLabel("计划发布时间", { exact: true });
    const row = page.getByRole("row").filter({ hasText: title });
    const edit = row.getByRole("link", { name: "编辑", exact: true });
    const update = page.getByRole("button", { name: "更新", exact: true });
    await signIn(page);
    await page.getByLabel("标题", { exact: true }).fill(title);
    await body(page).fill("定时发布正文");
    await status.selectOption("scheduled");
    await date.fill("2099-04-16T20:15");
    await expect(page.getByText(/本地时区 Asia\/Shanghai/)).toBeVisible();
    await expect(
      page.getByText("2099-04-16 12:15 UTC", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "创建", exact: true }).click();
    await expect(row).toContainText("已计划");
    const reader = await page.context().newPage();
    await reader.goto("/posts/" + title);
    await expect(
      reader.getByRole("heading", { name: "页面没有找到", exact: true }),
    ).toBeVisible();
    await reader.close();
    await edit.click();
    await expect(date).toHaveValue("2099-04-16T20:15");
    await date.fill("2099-05-03T09:00");
    await page.reload();
    await page.getByRole("button", { name: "恢复本地草稿" }).click();
    await expect(date).toHaveValue("2099-05-03T09:00");
    await update.click();
    await expect(row).toContainText("已计划");
    await edit.click();
    await expect(date).toHaveValue("2099-05-03T09:00");
    await page.getByRole("button", { name: "取消计划，改为草稿" }).click();
    await expect(status).toHaveValue("draft");
    await update.click();
    await expect(row).toContainText("草稿");
  });
});
