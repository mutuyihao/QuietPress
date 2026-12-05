import { afterEach, describe, it } from "vitest";
import { createD1DataClient } from "@/lib/db/d1/client";
import { openTestD1 } from "../helpers/d1";
import { verifyPublicReadContract } from "../helpers/public-read-contract";

describe("public read query contract on SQLite", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>> | undefined;
  afterEach(() => fixture?.sqlite.close());
  it("ranks all candidates, counts public relations and paginates ties without gaps", async () => {
    fixture = await openTestD1();
    await verifyPublicReadContract(
      fixture.db,
      createD1DataClient(fixture.db, "public"),
    );
  });
});
