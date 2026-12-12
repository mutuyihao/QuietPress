import { describe, expect, it } from "vitest";
import {
  benchmarkContent,
  createBenchmarkFixture,
  fixtureBody,
  parseBenchmarkArgs,
  percentile,
} from "@/scripts/benchmark-content";

describe("reproducible content benchmark", () => {
  it("generates varied 16 KiB articles and deterministic independent fixture databases", async () => {
    expect(Buffer.byteLength(fixtureBody(0))).toBe(16 * 1024);
    expect(fixtureBody(0)).toBe(fixtureBody(0));
    expect(fixtureBody(0)).not.toBe(fixtureBody(1));
    expect(new Set(fixtureBody(0).split(/\W+/)).size).toBeGreaterThan(100);
    const first = await createBenchmarkFixture(10),
      second = await createBenchmarkFixture(10);
    try {
      expect(first.fixtureSha256).toBe(second.fixtureSha256);
      expect(
        await first.db.query(
          "SELECT id,content_version,created_at,updated_at FROM posts ORDER BY id",
        ),
      ).toEqual(
        await second.db.query(
          "SELECT id,content_version,created_at,updated_at FROM posts ORDER BY id",
        ),
      );
      expect(
        await first.db.query("SELECT count(*) AS n FROM post_tags"),
      ).toEqual([{ n: 20 }]);
      await first.db.query("DELETE FROM posts");
      expect(await second.db.query("SELECT count(*) AS n FROM posts")).toEqual([
        { n: 10 },
      ]);
    } finally {
      first.sqlite.close();
      second.sqlite.close();
    }
  });

  it("compares real wide and summary queries, checking identities and bytes without machine timing limits", async () => {
    const result = await benchmarkContent({
      sizes: [100],
      samples: 2,
      warmups: 0,
    });
    expect(result.datasets[0].indexablePosts).toBe(65);
    const scenarios = result.datasets[0].scenarios;
    expect(scenarios.sitemap.optimized.sql.returnedRows).toBe(65);
    for (const value of Object.values(scenarios)) {
      expect(value.equivalent).toBe(true);
      expect(value.optimized.jsonBytes).toBeLessThan(value.baseline.jsonBytes);
      expect(value.optimized.sql.returnedJsonBytes).toBeLessThan(
        value.baseline.sql.returnedJsonBytes,
      );
      expect(value.optimized.timing.samples).toBe(2);
      expect(Number.isFinite(value.optimized.timing.p95Ms)).toBe(true);
    }
    expect(
      scenarios.adminPage.optimized.clientPropsJson?.jsonBytes,
    ).toBeLessThan(scenarios.adminPage.baseline.clientPropsJson!.jsonBytes);
  });

  it("limits CLI runs to the documented datasets and sample sizes", () => {
    expect(parseBenchmarkArgs([])).toMatchObject({
      sizes: [100, 1000, 10000],
      samples: 30,
    });
    expect(
      parseBenchmarkArgs(["--sizes", "100,1000", "--samples", "50"]),
    ).toMatchObject({ sizes: [100, 1000], samples: 50 });
    expect(() => parseBenchmarkArgs(["--samples", "0"])).toThrow();
    expect(() => parseBenchmarkArgs(["--sizes", "100000000"])).toThrow();
    expect(percentile([9, 1, 5, 3], 0.5)).toBe(3);
    expect(percentile([9, 1, 5, 3], 0.95)).toBe(9);
  });
});
