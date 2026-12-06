#!/usr/bin/env -S node --import tsx

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const pins = [
  ["haowjy/creative-writing-skills", "v0.11.1", "0ffb394569bc039fa78c6c5796676650ae3e758c"],
  ["haowjy/meridian-base", "v0.19.0", "b3810ca8e9bf046eeca329e4dda79df628ef79f7"],
  ["haowjy/writing-sync", "v0.2.1", "cbfb17cc9c233df62e3de7ac3d9137bcc2fea0d5"],
] as const;
const destination = fileURLToPath(
  new URL("../../apps/server/server/domains/packages/builtin/pack", import.meta.url),
);
const scratch = mkdtempSync(path.join(tmpdir(), "flow-writing-pack-"));

try {
  const parent = path.dirname(destination);
  mkdirSync(parent, { recursive: true });
  const bundle = mkdtempSync(path.join(parent, ".pack-"));
  try {
    const [root, ...dependencies] = pins.map(([repo, tag, commit]) => {
      const url = `https://github.com/${repo}`;
      const name = repo.split("/")[1];
      const checkout = path.join(scratch, name);
      const git = (...args: string[]) => execFileSync("git", ["-C", checkout, ...args]);
      execFileSync("git", ["init", "--quiet", checkout]);
      git("fetch", "--quiet", "--depth=1", url, `refs/tags/${tag}:refs/tags/${tag}`);
      const actual = git("rev-parse", `${tag}^{commit}`).toString().trim();
      if (actual !== commit) throw new Error(`${repo}'s ${tag} moved from ${commit} to ${actual}`);
      const archive = `${name}.tar.gz`;
      writeFileSync(
        path.join(bundle, archive),
        gzipSync(
          execFileSync("git", ["-C", checkout, "archive", "--prefix=tree/", commit], {
            maxBuffer: 64 * 1024 * 1024,
          }),
        ),
      );
      return { repo, tag, commit, archive };
    });
    writeFileSync(
      path.join(bundle, "pins.json"),
      `${JSON.stringify({ root, dependencies }, null, 2)}\n`,
    );
    rmSync(destination, { recursive: true, force: true });
    renameSync(bundle, destination);
  } finally {
    rmSync(bundle, { recursive: true, force: true });
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
