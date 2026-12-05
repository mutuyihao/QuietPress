import type { D1Executor } from "./transport";
import {
  AccessDenied,
  columnSql,
  decodeRow,
  encodeValue,
  project,
  published,
  visibility,
  type D1Access,
  type Row,
} from "./projection";
import { tables } from "./schema";
import { dialects, type QueryDialect } from "./dialect";

type Op =
  | "eq"
  | "neq"
  | "lte"
  | "lt"
  | "gte"
  | "gt"
  | "like"
  | "ilike"
  | "is"
  | "in";
interface Filter {
  name: string;
  op: Op;
  value: unknown;
}
interface Statement {
  sql: string;
  params: unknown[];
}
export interface Result {
  data: unknown;
  error: { message: string; code: string } | null;
  count?: number | null;
}

export function failed(error: unknown): Result {
  const message = error instanceof Error ? error.message : "D1 query failed";
  let code = "D1_ERROR";
  if (
    error &&
    typeof error === "object" &&
    "code" in error &&
    typeof error.code === "string"
  )
    code = error.code;
  if (/UNIQUE constraint failed/.test(message)) code = "23505";
  if (/FOREIGN KEY constraint failed/.test(message)) code = "23503";
  return { data: null, error: { message, code } };
}

function parseOr(expression: string): Filter[] {
  const tokens: string[] = [];
  let quoted = false,
    escaped = false,
    start = 0;
  for (let i = 0; i < expression.length; i++) {
    const c = expression[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (quoted && c === "\\") {
      escaped = true;
      continue;
    }
    if (c === '"') {
      quoted = !quoted;
      continue;
    }
    if (!quoted && c === ",") {
      tokens.push(expression.slice(start, i));
      start = i + 1;
    }
  }
  if (quoted) throw new Error("Invalid OR filter");
  tokens.push(expression.slice(start));
  return tokens.map((token) => {
    const m = /^([a-z_]+)\.(eq|like|ilike)\.(.*)$/s.exec(token);
    if (!m) throw new Error("Unsupported OR filter");
    return {
      name: m[1],
      op: m[2] as Op,
      value: m[3].startsWith('"') ? JSON.parse(m[3]) : m[3],
    };
  });
}

const comparison = {
  eq: "=",
  neq: "!=",
  lt: "<",
  lte: "<=",
  gt: ">",
  gte: ">=",
  is: "IS",
  like: "LIKE",
  ilike: "LIKE",
};
const publicInsertFields: Record<string, readonly string[]> = {
  comments: [
    "post_id",
    "parent_id",
    "author_name",
    "author_email",
    "author_website",
    "content",
    "status",
    "ip_hash",
  ],
  view_events: ["post_id"],
};

function publicInsertGuard(
  table: string,
  row: Row,
  dialect: QueryDialect,
): Statement {
  const rules = [
    `EXISTS(SELECT 1 FROM posts v WHERE v.id=? AND ${published("v", dialect)})`,
  ];
  const params: unknown[] = [row.post_id];
  if (table === "comments") {
    const {
      content,
      status = "pending",
      author_name = "Anonymous",
      author_email,
    } = row;
    if (
      status !== "pending" ||
      typeof content !== "string" ||
      !content.length ||
      content.length > 5000 ||
      typeof author_name !== "string" ||
      !author_name.length ||
      author_name.length > 80 ||
      (author_email != null &&
        (typeof author_email !== "string" || author_email.length > 320))
    )
      throw new AccessDenied();
    rules.push(
      "EXISTS(SELECT 1 FROM site_settings WHERE id='main' AND comments_enabled=1)",
    );
    if (row.parent_id != null) {
      rules.push(
        "EXISTS(SELECT 1 FROM comments c WHERE c.id=? AND c.post_id=? AND c.status='approved')",
      );
      params.push(row.parent_id, row.post_id);
    }
  }
  return { sql: rules.join(" AND "), params };
}

export class D1Query {
  private operation: "read" | "insert" | "upsert" | "update" | "delete" =
    "read";
  private payload: Row[] = [];
  private fields: string | null = null;
  private filters: Filter[][] = [];
  private ors: string[] = [];
  private ordering: { name: string; ascending: boolean }[] = [];
  private offset = 0;
  private maximum: number | null = null;
  private countRows = false;
  private headOnly = false;
  private cardinality: "list" | "one" | "optional" = "list";
  private conflict?: { onConflict?: string; ignoreDuplicates?: boolean };

  private readonly dialect: QueryDialect;

  constructor(
    private db: D1Executor,
    private table: string,
    private access: D1Access,
    dialect: keyof typeof dialects = "sqlite",
  ) {
    this.dialect = dialects[dialect];
  }

  select(fields = "*", options?: { count?: string; head?: boolean }) {
    this.fields = fields;
    this.countRows = Boolean(options?.count);
    this.headOnly = Boolean(options?.head);
    return this;
  }
  insert(rows: Row | Row[]) {
    this.operation = "insert";
    this.payload = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  update(row: Row) {
    this.operation = "update";
    this.payload = [row];
    return this;
  }
  delete() {
    this.operation = "delete";
    return this;
  }
  upsert(
    rows: Row | Row[],
    options?: { onConflict?: string; ignoreDuplicates?: boolean },
  ) {
    this.insert(rows);
    this.operation = "upsert";
    this.conflict = options;
    return this;
  }
  private condition(name: string, op: Op, value: unknown) {
    this.filters.push([{ name, op, value }]);
    return this;
  }
  eq(name: string, value: unknown) {
    return this.condition(name, "eq", value);
  }
  neq(name: string, value: unknown) {
    return this.condition(name, "neq", value);
  }
  lte(name: string, value: unknown) {
    return this.condition(name, "lte", value);
  }
  lt(name: string, value: unknown) {
    return this.condition(name, "lt", value);
  }
  gte(name: string, value: unknown) {
    return this.condition(name, "gte", value);
  }
  gt(name: string, value: unknown) {
    return this.condition(name, "gt", value);
  }
  is(name: string, value: unknown) {
    return this.condition(name, "is", value);
  }
  in(name: string, value: unknown[]) {
    return this.condition(name, "in", value);
  }
  or(expression: string) {
    this.ors.push(expression);
    return this;
  }
  order(name: string, options?: { ascending?: boolean }) {
    this.ordering.push({ name, ascending: options?.ascending !== false });
    return this;
  }
  limit(n: number) {
    this.maximum = n;
    return this;
  }
  range(from: number, to: number) {
    this.offset = from;
    this.maximum = to - from + 1;
    return this;
  }
  single() {
    this.cardinality = "one";
    return this;
  }
  maybeSingle() {
    this.cardinality = "optional";
    return this;
  }

  private where(): Statement {
    const params: unknown[] = [];
    const conditions = [
      visibility(this.table, this.table, this.access, this.dialect),
    ];
    for (const group of [...this.filters, ...this.ors.map(parseOr)]) {
      conditions.push(
        "(" +
          group
            .map(({ name, op, value }) => {
              const col = columnSql(
                this.table,
                this.table,
                name,
                this.access,
                this.dialect,
              );
              if (op === "in") {
                if (!Array.isArray(value)) throw new Error("Invalid IN filter");
                params.push(
                  JSON.stringify(value.map((v) => encodeValue(name, v))),
                );
                return this.dialect.inValues(col);
              }
              params.push(encodeValue(name, value));
              const operator =
                op === "is"
                  ? this.dialect.nullSafeEquality
                  : op === "ilike"
                    ? this.dialect.caseInsensitiveLike
                    : comparison[op];
              return `${col} ${operator} ?${op === "like" || op === "ilike" ? " ESCAPE '\\'" : ""}`;
            })
            .join(" OR ") +
          ")",
      );
    }
    return { sql: conditions.join(" AND "), params };
  }

  private output(alias: string) {
    return project(
      this.table,
      alias,
      this.fields ?? "*",
      this.access,
      this.dialect,
    )
      .map((c) => `${c.sql} AS "${c.key}"`)
      .join(",");
  }

  private async read() {
    const where = this.where();
    const source = `FROM "${this.table}" WHERE ${where.sql}`;
    const statements: Statement[] = [];
    if (this.countRows)
      statements.push({
        sql: `SELECT count(*) AS total ${source}`,
        params: where.params,
      });
    if (!this.headOnly) {
      let sql = `SELECT ${this.output(this.table)} ${source}`;
      if (this.ordering.length)
        sql +=
          " ORDER BY " +
          this.ordering
            .map(
              ({ name, ascending }) =>
                columnSql(
                  this.table,
                  this.table,
                  name,
                  this.access,
                  this.dialect,
                ) + (ascending ? " ASC" : " DESC"),
            )
            .join(",");
      const params = [...where.params];
      if (this.maximum !== null) {
        if (
          !Number.isSafeInteger(this.maximum) ||
          this.maximum < 0 ||
          !Number.isSafeInteger(this.offset) ||
          this.offset < 0
        )
          throw new Error("Invalid query range");
        sql += " LIMIT ? OFFSET ?";
        params.push(this.maximum, this.offset);
      }
      statements.push({ sql, params });
    }
    const sets =
      statements.length === 1
        ? [await this.db.query(statements[0].sql, statements[0].params)]
        : await this.db.batch(statements);
    const count = this.countRows ? Number(sets.shift()?.[0]?.total ?? 0) : null;
    return {
      data: this.headOnly ? null : this.shape(sets[0] ?? []),
      error: null,
      count,
    };
  }
  private shape(rows: Row[]) {
    if (this.cardinality === "list") return rows.map(decodeRow);
    if (rows.length === 1) return decodeRow(rows[0]);
    if (!rows.length && this.cardinality === "optional") return null;
    throw Object.assign(new Error("Query did not return exactly one row"), {
      code: "PGRST116",
    });
  }
  private entries(row: Row) {
    const allowed =
      this.access === "public"
        ? publicInsertFields[this.table]
        : Object.keys(tables[this.table]);
    return Object.entries(row)
      .filter(([, v]) => v !== undefined)
      .map(([key, value]) => {
        if (!allowed?.includes(key)) throw new AccessDenied();
        return [key, encodeValue(key, value)] as const;
      });
  }
  private insertStatement(row: Row): Statement {
    const entries = this.entries(row);
    if (!entries.length) throw new Error("Empty row");
    const guard =
      this.access === "public"
        ? publicInsertGuard(this.table, row, this.dialect)
        : { sql: "TRUE", params: [] };
    const keys = entries.map(([k]) => `"${k}"`);
    let sql = `INSERT INTO "${this.table}" (${keys.join(",")}) SELECT ${keys.map(() => "?").join(",")} WHERE ${guard.sql}`;
    if (this.operation === "upsert") {
      const target = this.conflict?.onConflict ?? "id";
      const cols = target.split(",").map((c) => c.trim());
      if (cols.some((c) => !Object.hasOwn(tables[this.table], c)))
        throw new Error("Invalid conflict target");
      const updates = entries
        .filter(([k]) => !cols.includes(k))
        .map(([k]) => `"${k}"=excluded."${k}"`);
      sql +=
        ` ON CONFLICT (${cols.map((c) => `"${c}"`).join(",")}) ` +
        (this.conflict?.ignoreDuplicates || !updates.length
          ? "DO NOTHING"
          : "DO UPDATE SET " + updates.join(","));
    }
    // Even a write requesting no result needs to distinguish a rejected
    // public insert from success when its row predicate changes concurrently.
    if (this.fields) sql += " RETURNING " + this.output(this.table);
    else if (this.access === "public") sql += " RETURNING 1 AS accepted";
    return { sql, params: [...entries.map(([, v]) => v), ...guard.params] };
  }
  private async write() {
    if (
      this.access === "public" &&
      (this.operation !== "insert" ||
        !Object.hasOwn(publicInsertFields, this.table) ||
        this.payload.length !== 1)
    )
      throw new AccessDenied();
    const statements: Statement[] = [];
    if (this.operation === "insert" || this.operation === "upsert") {
      for (const row of this.payload)
        statements.push(this.insertStatement(row));
    } else {
      const where = this.where();
      const entries =
        this.operation === "update" ? this.entries(this.payload[0]) : [];
      if (this.operation === "update" && !entries.length)
        throw new Error("Empty update");
      const action =
        this.operation === "delete"
          ? `DELETE FROM "${this.table}"`
          : `UPDATE "${this.table}" SET ${entries.map(([k]) => `"${k}"=?`).join(",")}`;
      statements.push({
        sql:
          `${action} WHERE ${where.sql}` +
          (this.fields ? " RETURNING " + this.output(this.table) : ""),
        params: [...entries.map(([, v]) => v), ...where.params],
      });
    }
    let rows: Row[] = [];
    if (statements.length === 1)
      rows = await this.db.query(statements[0].sql, statements[0].params);
    else if (statements.length) rows = (await this.db.batch(statements)).flat();
    if (this.access === "public" && !rows.length) throw new AccessDenied();
    return { data: this.fields ? this.shape(rows) : null, error: null };
  }
  private async execute(): Promise<Result> {
    try {
      if (!Object.hasOwn(tables, this.table)) throw new AccessDenied();
      return await (this.operation === "read" ? this.read() : this.write());
    } catch (error) {
      return failed(error);
    }
  }
  then(
    resolve: (result: Result) => unknown,
    reject?: (reason: unknown) => unknown,
  ) {
    return this.execute().then(resolve, reject);
  }
}
