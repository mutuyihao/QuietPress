import { rolldown } from "rolldown";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";

const output = resolve(".quietpress-tools/migrate.cjs");
const bundle = await rolldown({
  input: "scripts/migrate.ts",
  platform: "node",
  resolve: { alias: { "@": resolve(".") } },
});
try {
  await bundle.write({ file: output, format: "cjs", codeSplitting: false });
} finally {
  await bundle.close();
}
if (process.argv[2] !== "--build-only") {
  const child = spawnSync(
    process.execPath,
    [output, ...process.argv.slice(2)],
    { stdio: "inherit" },
  );
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
}
