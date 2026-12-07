import { posix } from "node:path";
import { expect, it } from "vitest";
import sharedAppConfig from "../../apps/app/vitest.config";
import isolatedAppConfig from "../../apps/app/vitest.isolated.config";
import { mockedAppTests } from "../../apps/app/vitest.mocked-files";
import sharedServerConfig from "../../apps/server/vitest.config";
import isolatedServerConfig from "../../apps/server/vitest.isolated.config";
import { mockedServerTests } from "../../apps/server/vitest.mocked-files";
import { asVitestGlob } from "../ci/vitest-shared";

// Read through import.meta.glob, not fs, so `vitest --changed` reruns this guard when any test,
// test-support or setup file changes.
const configs = import.meta.glob<string>("../../{apps,packages,tools}/*/vitest*.config.{ts,mts}", {
  query: "?raw",
  import: "default",
  eager: true,
});
const testSources = import.meta.glob<string>(
  [
    "../../{apps,packages,tools}/**/*.test.{ts,tsx,mts}",
    "../../{apps,packages,tools}/**/test-support/**/*.{ts,tsx,mts}",
    "../../{apps,packages,tools}/*/vitest.setup.ts",
    "!**/node_modules/**",
    "!../../tools/atlas/**",
  ],
  { query: "?raw", import: "default", eager: true },
);

const fromRepoRoot = (key: string) => posix.normalize(key).replace(/^(\.\.\/)+/, "");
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

it("rejects module mocks in isolate: false projects", () => {
  const isolateFalseRoots = Object.entries(configs)
    .filter(([, text]) => /isolate:\s*false/.test(text))
    .map(([key]) => `${posix.dirname(fromRepoRoot(key))}/`);
  const allowed = new Set([
    // Shared setup file applies its Lingui macro stubs uniformly to every @meridian/app test
    "apps/app/vitest.setup.ts",
    ...splitProjects.flatMap(({ root, mockedFiles }) =>
      mockedFiles.map((file) => `${root}/${file}`),
    ),
  ]);
  expect(isolateFalseRoots).toContain("apps/app/");
  const leaks = Object.entries(testSources).flatMap(([key, text]) => {
    const path = fromRepoRoot(key);
    if (allowed.has(path) || !isolateFalseRoots.some((root) => path.startsWith(root))) return [];
    return moduleMock.test(text) ? [path] : [];
  });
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
      expect(moduleMock.test(testSources[`../../${root}/${file}`] ?? "")).toBe(true);
    }
  },
);

it("escapes dynamic route brackets in Vitest globs", () => {
  expect(asVitestGlob("server/routes/api/threads/[threadId]/messages.post.test.ts")).toBe(
    "server/routes/api/threads/[[]threadId]/messages.post.test.ts",
  );
});
