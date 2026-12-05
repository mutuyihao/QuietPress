import { afterEach, describe, it } from "vitest";
import {
  assertLegacyFixtureProvenance,
  openEmptySqlite,
  verifyLegacyUpgrade,
} from "../helpers/legacy-upgrade";

describe("upgrade from the recorded original release", () => {
  let fixture: ReturnType<typeof openEmptySqlite> | undefined;
  afterEach(() => fixture?.sqlite.close());
  it("pins the original commit, source files and captured SQL/data digests", () => {
    assertLegacyFixtureProvenance();
  });
  it("preserves the old administrator, live session, content and timestamps across repeated upgrades", async () => {
    fixture = openEmptySqlite();
    await verifyLegacyUpgrade(fixture.db);
  });
});
