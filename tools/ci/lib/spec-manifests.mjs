import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const IGNORED_DIRS = new Set([
  ".git",
  ".nx",
  ".meridian",
  "_apalache-out",
  "dist",
  "node_modules",
  "out",
]);

export function discoverSpecs(rootDir = process.cwd()) {
  const specs = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith(".spec.json")) {
        const raw = JSON.parse(readFileSync(full, "utf8"));
        const relManifest = path.relative(rootDir, full).split(path.sep).join("/");
        const specPath = path
          .relative(rootDir, path.resolve(path.dirname(full), raw.spec))
          .split(path.sep)
          .join("/");
        specs.push({
          ...raw,
          manifestPath: relManifest,
          absManifestPath: full,
          specPath,
          absSpecPath: path.resolve(rootDir, specPath),
        });
      }
    }
  }
  walk(rootDir);
  return specs.sort((a, b) => a.name.localeCompare(b.name));
}
