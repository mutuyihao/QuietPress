import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, it } from "vitest";
import { openTestD1 } from "../helpers/d1";
import { verifyImportReceiptContract } from "../helpers/import-receipt-contract";

describe("durable import receipts on SQLite", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  const owner = randomUUID();
  beforeEach(async () => {
    fixture = await openTestD1();
    await fixture.db.query(
      "INSERT INTO d1_owner(singleton,id,email,password_hash,created_at) VALUES(1,?,'receipt@example.test','hash','2026-01-01')",
      [owner],
    );
  });
  afterEach(() => fixture.sqlite.close());
  it("commits counts and media with content, handles concurrent retries and rolls back late failures", async () => {
    await verifyImportReceiptContract(fixture.db, owner, "sqlite");
  });
});
