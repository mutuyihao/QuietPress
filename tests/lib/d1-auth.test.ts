import { beforeEach, afterEach, describe, expect, it } from "vitest";
import {
  authenticateSqlOwner,
  changeOwnerPassword,
  provisionSqlOwner,
  readOwnerSession,
  revokeOwnerSession,
} from "@/lib/auth/owner";
import { openTestD1 } from "../helpers/d1";

const email = "owner@example.test";
const password = "first-admin-password";

describe("D1 owner and sessions", () => {
  let store: Awaited<ReturnType<typeof openTestD1>>;
  beforeEach(async () => {
    store = await openTestD1();
  });
  afterEach(() => {
    store.sqlite.close();
  });

  it("provisions one owner, accepts a retry with the same credentials and refuses reassignment", async () => {
    const { db } = store;
    const ids = await Promise.all([
      provisionSqlOwner(db, email, password),
      provisionSqlOwner(db, email.toUpperCase(), password),
    ]);
    expect(ids[1]).toBe(ids[0]);
    await expect(
      provisionSqlOwner(db, email, "different-password"),
    ).rejects.toThrow("已有管理员");
    await expect(
      provisionSqlOwner(db, "other@example.test", password),
    ).rejects.toThrow("已有管理员");
    expect(await db.query("SELECT user_id FROM admin_profiles")).toEqual([
      { user_id: ids[0] },
    ]);
  });

  it("rotates the credential and current session, revokes other sessions and honors expiry and logout", async () => {
    const { db } = store;
    const id = await provisionSqlOwner(db, email, password);
    expect(await authenticateSqlOwner(db, email, "incorrect")).toBeNull();
    const first = (await authenticateSqlOwner(db, email, password))!;
    const second = (await authenticateSqlOwner(db, email, password))!;
    expect((await readOwnerSession(db, first))?.id).toBe(id);
    expect(
      (await db.query("SELECT token_hash FROM d1_sessions")).every(
        (row) => row.token_hash !== first && row.token_hash !== second,
      ),
    ).toBe(true);
    expect(
      await changeOwnerPassword(db, first, "incorrect", "a-new-password"),
    ).toBeNull();
    const rotated = (await changeOwnerPassword(
      db,
      first,
      password,
      "a-new-password",
    ))!;
    expect(await readOwnerSession(db, first)).toBeNull();
    expect(await readOwnerSession(db, second)).toBeNull();
    expect((await readOwnerSession(db, rotated))?.email).toBe(email);
    expect(await authenticateSqlOwner(db, email, password)).toBeNull();
    await revokeOwnerSession(db, rotated);
    expect(await readOwnerSession(db, rotated)).toBeNull();
    const expiring = (await authenticateSqlOwner(db, email, "a-new-password"))!;
    await db.query("UPDATE d1_sessions SET expires_at = 0");
    expect(await readOwnerSession(db, expiring)).toBeNull();
  });

  it("requires both owner credentials and a live administrator profile", async () => {
    const { db } = store;
    await provisionSqlOwner(db, email, password);
    const token = (await authenticateSqlOwner(db, email, password))!;
    await db.query("DELETE FROM admin_profiles");
    expect(await readOwnerSession(db, token)).toBeNull();
    expect(await authenticateSqlOwner(db, email, password)).toBeNull();
    await expect(provisionSqlOwner(db, email, password)).rejects.toThrow(
      "已有管理员",
    );
  });
});
