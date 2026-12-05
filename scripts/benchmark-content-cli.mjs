import { rolldown } from "rolldown";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = resolve(root, ".quietpress-tools/benchmark-content.cjs");
const bundle = await rolldown({
  input: resolve(root, "scripts/benchmark-content.ts"),
  platform: "node",
  resolve: { alias: { "@": root } },
});
try {
  await bundle.write({ file: output, format: "cjs", codeSplitting: false });
} finally {
  await bundle.close();
}
const child = spawnSync(process.execPath, [output, ...process.argv.slice(2)], {
  stdio: "inherit",
});
if (child.error) throw child.error;
process.exitCode = child.status ?? 1;
