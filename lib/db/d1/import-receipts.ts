import { z } from "zod";
import { planD1Import } from "./import";
import type { SqlDialect } from "./dialect";
import type { D1Executor } from "./transport";

const mediaItem = z.object({
  originalUrl: z.string(),
  importedUrl: z.string().optional(),
  path: z.string().optional(),
  error: z.string().optional(),
});
const mediaSchema = z.object({
  uploaded: z.array(mediaItem),
  failed: z.array(mediaItem),
  skipped: z.array(mediaItem),
});
const id = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const receiptSchema = z.object({
  operation_id: id,
  request_hash: z.string().regex(/^[0-9a-f]{64}$/),
});
const requestSchema = receiptSchema.extend({
  attempt_id: id,
  media_result: mediaSchema,
  media_provider: z.string().min(1).max(100).nullable(),
});
const counters = [
  "tags_created",
  "tags_reused",
  "tags_updated",
  "posts_created",
  "posts_overwritten",
  "posts_skipped",
  "posts_duplicated",
] as const;
type ImportCounts = { settings_imported: boolean } & Record<
  (typeof counters)[number],
  number
>;

export type ImportReceiptResult =
  | {
      operationId: string;
      attemptId: string;
      result: { database: ImportCounts; media: z.infer<typeof mediaSchema> };
      replayed: boolean;
    }
  | { code: "IMPORT_REQUEST_REUSED" };

function decodeReceipt(
  row: Record<string, unknown>,
  requestHash: string,
  replayed: boolean,
): ImportReceiptResult {
  if (row.request_hash !== requestHash)
    return { code: "IMPORT_REQUEST_REUSED" };
  if (row.state !== "committed")
    throw new Error("Import result is not yet confirmed");
  const counts = Object.fromEntries(
    counters.map((key) => [key, Number(row[key])]),
  );
  if (
    !Object.values(counts).every(
      (value) => Number.isSafeInteger(value) && value >= 0,
    )
  )
    throw new Error("Invalid import receipt counts");
  return {
    operationId: String(row.operation_id),
    attemptId: String(row.attempt_id),
    replayed,
    result: {
      database: {
        settings_imported: Number(row.settings_imported) === 1,
        ...counts,
      } as ImportCounts,
      media: mediaSchema.parse(JSON.parse(String(row.media_result))),
    },
  };
}

export async function readImportReceipt(
  db: D1Executor,
  args: Record<string, unknown>,
  editorId: string,
): Promise<ImportReceiptResult | null> {
  const input = receiptSchema.parse(args);
  const [row] = await db.query(
    "SELECT * FROM import_operations WHERE editor_id=? AND operation_id=?",
    [editorId, input.operation_id],
  );
  return row ? decodeReceipt(row, input.request_hash, true) : null;
}

export async function importWithReceipt(
  db: D1Executor,
  args: Record<string, unknown>,
  editorId: string,
  dialect: SqlDialect,
): Promise<ImportReceiptResult> {
  const input = requestSchema.parse(args);
  const plan = planD1Import(args, editorId, dialect, {
    operationId: input.operation_id,
  });
  try {
    const results = await db.batch([
      {
        sql: "INSERT INTO import_operations(editor_id,operation_id,request_hash,attempt_id,media_result,media_provider,state) VALUES(?,?,?,?,?,?,'pending')",
        params: [
          editorId,
          input.operation_id,
          input.request_hash,
          input.attempt_id,
          JSON.stringify(input.media_result),
          input.media_provider,
        ],
      },
      ...plan.statements,
      {
        sql: "UPDATE import_operations SET state='committed' WHERE editor_id=? AND operation_id=?",
        params: [editorId, input.operation_id],
      },
      {
        sql: "SELECT * FROM import_operations WHERE editor_id=? AND operation_id=?",
        params: [editorId, input.operation_id],
      },
    ]);
    const row = results.at(-1)?.[0];
    if (!row) throw new Error("Import receipt missing");
    return decodeReceipt(row, input.request_hash, false);
  } catch (error) {
    // A duplicate claim rolls back the whole attempt. A lost response may instead
    // hide a committed attempt. Only an observed receipt confirms the outcome;
    // absence (or a failed lookup) never proves rollback after a transport error.
    try {
      const receipt = await readImportReceipt(db, input, editorId);
      if (receipt) return receipt;
    } catch {}
    throw error;
  }
}
