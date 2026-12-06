import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import sharedAppConfig from "../../apps/app/vitest.config";
import isolatedAppConfig from "../../apps/app/vitest.isolated.config";
import { mockedAppTests } from "../../apps/app/vitest.mocked-files";
import sharedServerConfig from "../../apps/server/vitest.config";
import isolatedServerConfig from "../../apps/server/vitest.isolated.config";
import { mockedServerTests } from "../../apps/server/vitest.mocked-files";
import { asVitestGlob } from "../ci/vitest-shared";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");
const moduleMock = /\bvi\s*\.\s*(?:mock|doMock)\s*\(/;

const splitProjects = [
  {
    name: "app",
    root: "apps/app",
    shared: sharedAppConfig,
    isolated: isolatedAppConfig,
    mockedFiles: mockedAppTests,
  },
  {
    name: "server",
    root: "apps/server",
    shared: sharedServerConfig,
    isolated: isolatedServerConfig,
    mockedFiles: mockedServerTests,
  },
] as const;

function walk(directory: string): string[] {
  const listed = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", directory],
    { cwd: repoRoot, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return listed
    .split("\0")
    .filter(Boolean)
    .map((path) => join(repoRoot, path))
    .filter((path) => existsSync(path));
}

function isolateFalseRoots(): string[] {
  const roots = new Set<string>();
  for (const path of walk(repoRoot)) {
    if (!path.endsWith(".ts") || !path.includes("vitest")) continue;
    if (!/vitest(?:\.[^/]+)?\.config\.ts$/.test(path) && !path.endsWith("vitest.config.mts"))
      continue;
    if (/isolate:\s*false/.test(readFileSync(path, "utf8"))) roots.add(dirname(path));
  }
  return [...roots];
}

it("rejects module mocks in isolate: false projects", () => {
  const allowed = new Set([
    // Shared setup file applies its Lingui macro stubs uniformly to every @meridian/app test
    join(repoRoot, "apps/app/vitest.setup.ts"),
    ...splitProjects.flatMap(({ root, mockedFiles }) =>
      mockedFiles.map((file) => join(repoRoot, root, file)),
    ),
  ]);
  const leaks = isolateFalseRoots().flatMap((root) =>
    walk(root).flatMap((path) => {
      if (!/\.(?:ts|tsx|mts)$/.test(path) || allowed.has(path)) return [];
      return moduleMock.test(readFileSync(path, "utf8")) ? [relative(repoRoot, path)] : [];
    }),
  );
  expect(leaks).toEqual([]);
});

it.each(splitProjects)(
  "keeps mocked $name tests in exactly the isolated project",
  ({ name, root, shared, isolated, mockedFiles }) => {
    if (typeof shared === "function" || typeof isolated === "function") {
      throw new Error(`${name} Vitest configs must remain static objects`);
    }
    expect(shared.test?.isolate).toBe(false);
    expect(isolated.test?.isolate).toBe(true);
    for (const file of mockedFiles) {
      const glob = asVitestGlob(file);
      expect(shared.test?.exclude).toContain(glob);
      expect(isolated.test?.include).toContain(glob);
      expect(moduleMock.test(readFileSync(join(repoRoot, root, file), "utf8"))).toBe(true);
    }
  },
);

it("escapes dynamic route brackets in Vitest globs", () => {
  expect(asVitestGlob("server/routes/api/threads/[threadId]/messages.post.test.ts")).toBe(
    "server/routes/api/threads/[[]threadId]/messages.post.test.ts",
  );
});
