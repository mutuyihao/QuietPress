// Run on the host, in the same working directory/data volume as Next.js.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
const dir = resolve(process.env.QUIETPRESS_DATA_DIR || ".quietpress");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const path = join(dir, "setup-key");
try {
  writeFileSync(path, randomBytes(32).toString("base64url"), {
    mode: 0o600,
    flag: "wx",
  });
} catch (error) {
  if (error.code !== "EEXIST") throw error;
}
console.log(readFileSync(path, "utf8").trim());
