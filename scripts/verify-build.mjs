// Runtime volume contents belong only to the installed site. Both standalone and
// platform deployments consume Next's file traces, including the separate proxy trace.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
const root = process.cwd();
const privateDirs = [
  resolve(root, ".quietpress"),
  resolve(process.env.QUIETPRESS_DATA_DIR || ".quietpress"),
];
function checkTrace(path) {
  const { files } = JSON.parse(readFileSync(path, "utf8"));
  if (
    files.some((entry) => {
      const source = resolve(dirname(path), entry);
      return privateDirs.some(
        (dir) => source === dir || source.startsWith(dir + sep),
      );
    })
  )
    throw new Error(
      "Next.js attempted to package the site's private data directory: " + path,
    );
}
function inspect(dir) {
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, file.name);
    if (file.isDirectory()) {
      if (
        !["cache", "dev", "standalone", "static", "node_modules"].includes(
          file.name,
        )
      )
        inspect(path);
    } else if (file.name.endsWith(".nft.json")) checkTrace(path);
  }
}
inspect(join(root, ".next"));
if (existsSync(join(root, ".next", "standalone", ".quietpress")))
  throw new Error("Private site data found in standalone output.");
