import { booleanColumns, jsonColumns, tables } from "./schema";

import type { QueryDialect } from "./dialect";

export type D1Access = "public" | "admin" | "service";
export type Row = Record<string, unknown>;
export class AccessDenied extends Error {
  code = "42501";
  constructor() {
    super("Operation not permitted");
  }
}

const publicColumns: Record<string, readonly string[]> = {
  posts: Object.keys(tables.posts).filter((key) => key !== "author_id"),
  tags: Object.keys(tables.tags),
  post_tags: ["post_id", "tag_id"],
  post_slug_redirects: ["id", "slug", "post_id", "created_at"],
  comments: [
    "id",
    "post_id",
    "parent_id",
    "author_name",
    "content",
    "status",
    "created_at",
  ],
  site_settings: [
    "id",
    "site_name",
    "site_description",
    "base_url",
    "author_name",
    "default_og_image_url",
    "comments_enabled",
    "about_content",
    "social_links",
    "updated_at",
  ],
};
export function columnsFor(table: string, access: D1Access): readonly string[] {
  if (!Object.hasOwn(tables, table)) throw new AccessDenied();
  if (access !== "public") return Object.keys(tables[table]);
  if (!Object.hasOwn(publicColumns, table)) throw new AccessDenied();
  return publicColumns[table];
}
export function published(alias: string, dialect: QueryDialect) {
  return `${alias}.status='published' AND ${alias}.published_at <= ${dialect.utcNow}`;
}
export function visibility(
  table: string,
  alias: string,
  access: D1Access,
  dialect: QueryDialect,
): string {
  if (access !== "public") return "TRUE";
  columnsFor(table, access);
  if (table === "posts") return published(alias, dialect);
  if (["post_tags", "post_slug_redirects", "comments"].includes(table)) {
    const postVisible = `EXISTS(SELECT 1 FROM posts v WHERE v.id=${alias}.post_id AND ${published("v", dialect)})`;
    return table === "comments"
      ? `${alias}.status='approved' AND ${postVisible}`
      : postVisible;
  }
  return "TRUE";
}

interface Relation {
  source: string;
  target: string;
  many?: boolean;
}
const relations: Record<string, Record<string, Relation>> = {
  posts: { post_tags: { source: "id", target: "post_id", many: true } },
  post_tags: {
    posts: { source: "post_id", target: "id" },
    tags: { source: "tag_id", target: "id" },
  },
  comments: { posts: { source: "post_id", target: "id" } },
  mcp_oauth_tokens: {
    mcp_oauth_clients: { source: "client_id", target: "client_id" },
  },
};
function relationship(table: string, next: string): Relation {
  if (
    !Object.hasOwn(relations, table) ||
    !Object.hasOwn(relations[table], next)
  )
    throw new AccessDenied();
  return relations[table][next];
}
export function columnSql(
  table: string,
  alias: string,
  name: string,
  access: D1Access,
  dialect: QueryDialect,
): string {
  if (columnsFor(table, access).includes(name)) return `${alias}."${name}"`;
  // PostgREST uses relation(column) to sort parent rows by a to-one relation.
  // Keep the same identifier whitelist and to-one check as dotted filters.
  const normalized = name.replace(/^([a-z_]+)\(([a-z_]+)\)$/, "$1.$2");
  const path = normalized.split(".");
  if (path.length !== 2) throw new AccessDenied();
  const [next, key] = path;
  const relation = relationship(table, next);
  if (relation.many || !columnsFor(next, access).includes(key))
    throw new AccessDenied();
  return `(SELECT f."${key}" FROM "${next}" f WHERE f."${relation.target}"=${alias}."${relation.source}" AND ${visibility(next, "f", access, dialect)})`;
}

function splitFields(fields: string): string[] {
  const result: string[] = [];
  let depth = 0,
    start = 0;
  for (let i = 0; i < fields.length; i++) {
    if (fields[i] === "(") depth++;
    if (fields[i] === ")") depth--;
    if (depth < 0) throw new Error("Invalid projection");
    if (fields[i] === "," && depth === 0) {
      result.push(fields.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) throw new Error("Invalid projection");
  return [...result, fields.slice(start).trim()];
}

interface ProjectedColumn {
  key: string;
  sql: string;
  nested?: boolean;
}

export function project(
  table: string,
  alias: string,
  fields: string,
  access: D1Access,
  dialect: QueryDialect,
  depth = 0,
): ProjectedColumn[] {
  if (depth > 4) throw new Error("Projection is too deeply nested");
  const allowed = columnsFor(table, access);
  const result: ProjectedColumn[] = [];
  for (const field of splitFields(fields)) {
    if (field === "*") {
      for (const key of allowed) result.push({ key, sql: `${alias}."${key}"` });
      continue;
    }
    const nested = /^([a-z_]+)(?:!inner)?\((.*)\)$/.exec(field);
    if (!nested) {
      if (!allowed.includes(field)) throw new AccessDenied();
      result.push({ key: field, sql: `${alias}."${field}"` });
      continue;
    }
    const [, next, childFields] = nested;
    const rel = relationship(table, next);
    const child = `j${depth}`;
    const childColumns = project(
      next,
      child,
      childFields,
      access,
      dialect,
      depth + 1,
    );
    const object = `${dialect.jsonObject}(${childColumns
      .map((col) => {
        // SQLite JSON aggregates preserve nested JSON only when marked as JSON.
        const expression =
          col.nested || jsonColumns.has(col.key)
            ? dialect.jsonValue(col.sql)
            : col.sql;
        return `'${col.key}',${expression}`;
      })
      .join(",")})`;
    const value = rel.many ? dialect.aggregateArray(object) : object;
    result.push({
      key: next,
      nested: true,
      sql: `(SELECT ${value} FROM "${next}" ${child} WHERE ${child}."${rel.target}"=${alias}."${rel.source}" AND ${visibility(next, child, access, dialect)})`,
    });
  }
  return result;
}

export function decodeRow(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => {
      if (value === null) return [key, null];
      if (booleanColumns.has(key)) return [key, Boolean(value)];
      if (jsonColumns.has(key))
        return [key, typeof value === "string" ? JSON.parse(value) : value];
      if (Object.hasOwn(tables, key)) {
        const nested = typeof value === "string" ? JSON.parse(value) : value;
        return [
          key,
          Array.isArray(nested)
            ? nested.map(decodeRow)
            : nested && decodeRow(nested),
        ];
      }
      return [key, value];
    }),
  );
}
export function encodeValue(column: string, value: unknown): unknown {
  if (value === null) return null;
  if (jsonColumns.has(column)) return JSON.stringify(value);
  if (typeof value === "boolean") return Number(value);
  if (
    typeof value === "string" &&
    (column.endsWith("_at") || column === "published_at")
  ) {
    const date = new Date(value);
    if (!Number.isFinite(date.valueOf())) throw new Error("Invalid date");
    return date.toISOString();
  }
  if (typeof value === "string" || typeof value === "number") return value;
  throw new Error("Invalid database value");
}
