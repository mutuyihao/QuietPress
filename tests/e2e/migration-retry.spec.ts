import { randomUUID } from "node:crypto";
import { expect, test } from "./fixtures";

test("repeating a duplicate import returns its receipt without duplicating again", async ({
  page,
}) => {
  await page.goto("/auth/login?next=/admin/settings/migration");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/settings\/migration$/);
  const exported = await page.request.get("/api/admin/migration/export");
  expect(exported.ok()).toBe(true);
  const original = await exported.json();
  const post = original.posts.find(
    (value: { slug: string }) => value.slug === "e2e-indexed-001",
  );
  expect(post).toBeTruthy();
  const title = `导入回执 ${randomUUID()}`;
  const operationId = randomUUID();
  const payload = {
    operationId,
    package: {
      ...original,
      meta: { ...original.meta, counts: { posts: 1, tags: 0, media: 0 } },
      settings: null,
      tags: [],
      media: [],
      posts: [{ ...post, title, tag_slugs: [] }],
    },
    options: {
      importSettings: false,
      importMedia: false,
      postActions: { [post.slug]: "duplicate" },
      tagActions: {},
    },
  };
  const send = () =>
    page.request.post("/api/admin/migration/import", {
      headers: { Origin: "http://127.0.0.1:3217" },
      data: payload,
    });
  const first = await send();
  expect(first.status()).toBe(200);
  const result = (await first.json()).data.result;
  expect(result.database.posts_duplicated).toBe(1);
  const retry = await send();
  expect(retry.status()).toBe(200);
  expect((await retry.json()).data.result).toEqual({
    ...result,
    replayed: true,
  });
  await page.goto(`/admin?q=${encodeURIComponent(title)}`);
  await expect(page.getByRole("row").filter({ hasText: title })).toHaveCount(1);
});
