import assert from "node:assert/strict";
import { linkSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { DEV_LOG } from "../../../dev/lib/dev-stack.ts";

const startupCount = () =>
  [...readFileSync(DEV_LOG, "utf8").matchAll(/"name":"startup\.complete"/g)].length;
const before = startupCount();
assert.ok(before > 0, "the dev server did not record a completed startup");
const dependency = createRequire(import.meta.url).resolve("postgres");
const sibling = mkdtempSync(join(dirname(realpathSync(process.cwd())), ".qa-dev-watcher-"));
try {
  const path = join(sibling, "shared-pnpm-inode");
  linkSync(dependency, path);
  rmSync(path);
  await setTimeout(10_000);
  assert.equal(startupCount(), before, "a sibling hardlink rebuilt the dev server");
  const url = new URL("/readyz", process.env.MF_SERVER_URL);
  assert.ok((await fetch(url)).ok, "the dev server stopped responding");
  console.log(
    "Linking and unlinking a pnpm dependency from a sibling directory did not rebuild the dev server.",
  );
} finally {
  rmSync(sibling, { recursive: true });
}
