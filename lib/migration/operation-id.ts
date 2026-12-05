import { createHash } from "node:crypto";

// MCP's established idempotency keys need not be UUIDs. Keep their identity
// stable and scoped to the authenticated editor across retries and processes.
export function migrationOperationId(editorId: string, key: string): string {
  const bytes = createHash("sha256")
    .update(
      JSON.stringify(["quietpress-import-v1", editorId.toLowerCase(), key]),
    )
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
