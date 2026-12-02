export type SqlDialect = "sqlite" | "postgres";
export function jsonTextValues(dialect: SqlDialect) {
  return dialect === "postgres"
    ? "jsonb_array_elements_text(CAST(CAST(? AS text) AS jsonb)) AS items(value)"
    : "json_each(?)";
}

export interface QueryDialect {
  utcNow: string;
  caseInsensitiveLike: string;
  nullSafeEquality: string;
  jsonObject: string;
  jsonValue(value: string): string;
  aggregateArray(expression: string): string;
  inValues(column: string): string;
}

export const dialects: Record<SqlDialect, QueryDialect> = {
  sqlite: {
    utcNow: "strftime('%Y-%m-%dT%H:%M:%fZ','now')",
    caseInsensitiveLike: "LIKE",
    nullSafeEquality: "IS",
    jsonObject: "json_object",
    jsonValue: (value) => `json(${value})`,
    aggregateArray: (value) => `json_group_array(${value})`,
    inValues: (column) => `${column} IN (SELECT value FROM json_each(?))`,
  },
  postgres: {
    utcNow: `to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`,
    caseInsensitiveLike: "ILIKE",
    nullSafeEquality: "IS NOT DISTINCT FROM",
    jsonObject: "jsonb_build_object",
    jsonValue: (value) => `CAST(${value} AS jsonb)`,
    aggregateArray: (value) => `coalesce(jsonb_agg(${value}), '[]'::jsonb)`,
    inValues: (column) =>
      `CAST(${column} AS text) IN (SELECT jsonb_array_elements_text(CAST(CAST(? AS text) AS jsonb)))`,
  },
};
