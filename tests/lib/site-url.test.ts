import { afterEach, describe, expect, it, vi } from "vitest";
import { getDefaultSiteUrl } from "@/lib/env";

describe("deployment site URL", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the production project's domain, or the preview deployment's own domain", () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "");
    vi.stubEnv("VERCEL_PROJECT_PRODUCTION_URL", "blog.example");
    vi.stubEnv("VERCEL_URL", "pr-10.example");
    vi.stubEnv("VERCEL_ENV", "production");
    expect(getDefaultSiteUrl()).toBe("https://blog.example");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(getDefaultSiteUrl()).toBe("https://pr-10.example");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://custom.example/");
    expect(getDefaultSiteUrl()).toBe("https://custom.example");
  });
});
