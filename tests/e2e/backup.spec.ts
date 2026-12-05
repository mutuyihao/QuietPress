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
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载完整备份", exact: true }).click();
  const archive = await download;
  expect(archive.suggestedFilename()).toBe("quietpress-backup-v2.json");
  const file = testInfo.outputPath("backup.json");
  await archive.saveAs(file);
  await page.getByLabel("从完整备份恢复", { exact: true }).setInputFiles(file);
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
});
