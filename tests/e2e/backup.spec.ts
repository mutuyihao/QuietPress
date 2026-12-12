import { readFile } from "node:fs/promises";
import { expect, test } from "./fixtures";

test("the backup screen downloads a complete archive and rejects restoration over existing content", async ({
  page,
}, testInfo) => {
  await page.goto("/auth/login?next=/admin/settings/migration");
  await page.getByLabel("邮箱").fill("e2e@example.test");
  await page.getByLabel("密码").fill("quietpress-e2e-password-123!");
  await page.getByRole("button", { name: "登录", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "下载完整备份", exact: true }),
  ).toBeVisible();
  const omit = page.getByRole("checkbox", {
    name: "保留阅读总数，省略逐次记录",
    exact: true,
  });
  await expect(omit).not.toBeChecked();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载完整备份", exact: true }).click();
  const archive = await download;
  expect(archive.suggestedFilename()).toBe("quietpress-backup-v2.json");
  const file = testInfo.outputPath("backup.json");
  await archive.saveAs(file);
  const full = JSON.parse(await readFile(file, "utf8"));
  expect(full.data).not.toHaveProperty("view_events_omitted");
  const restoreInput = page.getByLabel("从备份恢复", { exact: true });
  await restoreInput.setInputFiles(file);
  await expect(
    page.getByRole("button", { name: "确认恢复到空站", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "确认恢复到空站", exact: true })
    .click();
  await expect(
    page.getByRole("alert").filter({ hasText: "只能恢复到" }),
  ).toBeVisible();
  for (const width of [1440, 768, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect
      .poll(() =>
        page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      )
      .toBe(true);
    await page
      .getByRole("button", { name: "下载完整备份", exact: true })
      .scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`backup-${width}.png`),
      fullPage: false,
    });
  }
  await omit.check();
  const nextDownload = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "下载不含阅读明细的备份", exact: true })
    .click();
  const compact = await nextDownload;
  expect(compact.suggestedFilename()).toBe(
    "quietpress-backup-v2-no-view-events.json",
  );
  const compactFile = testInfo.outputPath("no-view-events.json");
  await compact.saveAs(compactFile);
  const partial = JSON.parse(await readFile(compactFile, "utf8"));
  expect(partial.data.view_events_omitted).toBe(true);
  expect(partial.data.view_events).toEqual([]);
  expect(partial.data.posts).toEqual(full.data.posts);
  await omit.uncheck();
  await restoreInput.setInputFiles(compactFile);
  const warning = page.getByText(/此备份仅保留每篇文章的阅读总数/);
  await expect(warning).toBeVisible();
  await expect(
    page.getByRole("button", { name: "确认恢复到空站" }),
  ).toBeEnabled();
  await restoreInput.setInputFiles(file);
  await expect(warning).toHaveCount(0);
});
