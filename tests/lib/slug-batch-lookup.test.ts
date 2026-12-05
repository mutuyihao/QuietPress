import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRepositories } from "@/lib/db";
import { createD1DataClient } from "@/lib/db/d1";
import type { D1Executor } from "@/lib/db/d1/transport";
import { openTestD1 } from "../helpers/d1";

describe("batched slug lookup priority and query bounds", () => {
  let fixture: Awaited<ReturnType<typeof openTestD1>>;
  let queries: string[];
  let db: D1Executor;
  beforeEach(async () => {
    fixture = await openTestD1();
    await fixture.db.batch([
      {
        sql: "INSERT INTO posts(id,title,slug,content_markdown,status,published_at) VALUES('secondary','Secondary','hello world','Body','published','2020-01-01'),('preferred','Preferred','hello-world','Body','published','2020-01-01'),('hidden','Hidden','mixed-name','Private','draft',NULL),('visible','Visible','mixed name','Body','published','2020-01-01')",
      },
      {
        sql: "INSERT INTO post_slug_redirects(id,post_id,slug) VALUES('r1','hidden','old-alias'),('r2','visible','old alias')",
      },
    ]);
    queries = [];
    db = {
      query: async (sql, params) => {
        queries.push(sql);
        return fixture.db.query(sql, params);
      },
      batch: async (statements) => {
        queries.push(...statements.map((statement) => statement.sql));
        return fixture.db.batch(statements);
      },
    };
  });
  afterEach(() => fixture.sqlite.close());
  const repo = () => createRepositories(createD1DataClient(db, "admin")).posts;

  it("selects the earliest matching variant independently of database row order in one query", async () => {
    expect(await repo().getBySlug("hello-world")).toMatchObject({
      id: "preferred",
    });
    expect(queries).toHaveLength(1);
  });
  it("does not let a hidden exact variant block a later visible variant", async () => {
    expect(await repo().getBySlug("mixed-name")).toMatchObject({
      id: "visible",
    });
    expect(queries).toHaveLength(1);
    expect(await repo().getBySlugAny("mixed-name")).toMatchObject({
      id: "hidden",
    });
  });
  it("batches redirect targets and skips hidden targets while retaining alias priority", async () => {
    expect(await repo().getBySlug("old-alias")).toMatchObject({
      id: "visible",
    });
    expect(queries).toHaveLength(3);
    expect(await repo().getBySlugAny("old-alias")).toMatchObject({
      id: "hidden",
    });
    expect(queries).toHaveLength(6);
  });
  it("finishes a missing encoded or legacy URL with two queries", async () => {
    expect(await repo().getBySlug("not%20a%20real%20post")).toBeNull();
    expect(queries).toHaveLength(2);
  });
  it("uses the same variant priority for tag metadata and tag article queries", async () => {
    await fixture.db.query(
      "INSERT INTO tags(id,name,slug) VALUES('secondary','Secondary','tag name'),('preferred','Preferred','tag-name')",
    );
    const tags = createRepositories(createD1DataClient(db, "public")).tags;
    expect(await tags.getBySlug("tag-name")).toMatchObject({
      id: "preferred",
      slug: "tag-name",
    });
    expect(queries).toHaveLength(1);
  });
});
