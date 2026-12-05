import { expect, it } from "vitest";
import { getInstallationConfig } from "@/lib/install/config";

it("starts without inheriting the developer's installed site", () => {
  expect(Boolean(getInstallationConfig())).toBe(false);
});
