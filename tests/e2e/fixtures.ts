import { createHash } from "node:crypto";
import { test as base } from "@playwright/test";

// Give independent browser users independent rate-limit identities on the local
// trusted-proxy fixture. Production rate limits stay enabled and unchanged.
export const test = base.extend({
  page: async ({ page }, providePage, testInfo) => {
    const identity = createHash("sha256").update(testInfo.testId).digest();
    await page.setExtraHTTPHeaders({
      "X-Forwarded-For": `198.18.${identity[0]}.${identity[1]}`,
    });
    await providePage(page);
  },
});
export { expect, type Page } from "@playwright/test";
