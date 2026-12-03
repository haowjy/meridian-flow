import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import { readImportRecord } from "../../../../apps/server/server/domains/packages/domain/import/import-record.js";
import {
  createBoundAgentCatalog,
  createFetchBudget,
  createGithubPackageFetcher,
  createInMemoryAgentRevisionStore,
  createPackageFetchCache,
  FETCH_LIMITS,
  FetchBudgetError,
  type FetchLimits,
} from "../../../../apps/server/server/domains/packages/index.js";
import { createInMemoryLevelFiles } from "../../../../apps/server/server/test-support/in-memory-level-files.js";

const sha = "0123456789abcdef0123456789abcdef01234567";
const url = "https://github.com/example/pack";
const FILES = 200;
const FILE_BYTES = 20_000;

/** One ustar header block; GitHub wraps every entry in `<owner>-<repo>-<shortsha>/`. */
function header(name: string, size: number, type: "0" | "5"): Buffer {
  const block = Buffer.alloc(512);
  const field = (value: string, offset: number, length: number) =>
    block.write(value, offset, length, "ascii");
  field(name, 0, 100);
  field("0000644\0", 100, 8);
  field("0000000\0", 108, 8);
  field("0000000\0", 116, 8);
  field(`${size.toString(8).padStart(11, "0")}\0`, 124, 12);
  field("00000000000\0", 136, 12);
  field("        ", 148, 8);
  field(type, 156, 1);
  field("ustar\0", 257, 6);
  field("00", 263, 2);
  const sum = block.reduce((total, byte) => total + byte, 0);
  field(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return block;
}

function archive(files: Record<string, Buffer | string>) {
  const root = `pack-${sha}/`;
  const parts = [header(root, 0, "5")];
  for (const [path, text] of Object.entries(files)) {
    const body = Buffer.from(text);
    parts.push(header(root + path, body.length, "0"), body);
    parts.push(Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

const tarball = archive(
  Object.fromEntries(
    Array.from({ length: FILES }, (_, index) => [`skills/s${index}.md`, randomBytes(FILE_BYTES)]),
  ),
);
const fakeRepo = (files: Record<string, string>, tags: Record<string, string> = {}) => ({
  files,
  tags,
});
const latest = "a".repeat(40);
const older = "b".repeat(40);
const tagObject = "c".repeat(40);
const skill = (name: string) => `---\nname: ${name}\ndescription: Use ${name}.\n---\n# ${name}\n`;
const one = "skills/one/SKILL.md";
const two = "skills/two/SKILL.md";
const readme = "# Just a README\n";
const newer = '[package]\nname = "later"\nversion = "1.0.0"\nschema = 99\n';
const broken = "[package\n";
const repos = new Map([
  [
    "tagged",
    fakeRepo(
      {
        [one]: skill("one"),
        [two]: skill("two"),
        "skills/two/extra.txt": "payload",
        "trailing /keep.txt": "not a stable path",
        "name~abcde": "not a stable path",
        "r@live/x": "not a stable path",
      },
      { "v2.9.0": older, nightly: sha, "v2.10.0": latest },
    ),
  ],
  ["readme", fakeRepo({ "README.md": readme })],
  ["later", fakeRepo({ "mars.toml": newer })],
  ["broken", fakeRepo({ "mars.toml": broken })],
  ["other", fakeRepo({ [one]: skill("one") })],
  [
    "market",
    fakeRepo({
      ".claude-plugin/marketplace.json": JSON.stringify({
        name: "market",
        plugins: [
          { name: "here", source: "./plugins/here" },
          { name: "there", source: "./plugins/there" },
        ],
      }),
      "plugins/here/skills/one/SKILL.md": skill("one"),
      "plugins/here/note.txt": "package's own text",
      "plugins/there/skills/two/SKILL.md": skill("two"),
    }),
  ],
]);
let taggedDownloads = 0;

const fakeGithub: typeof fetch = async (input, init) => {
  await sleep(5);
  if (init?.signal?.aborted) throw init.signal.reason;
  const target = String(input);
  if (target === "https://api.github.com/repos/example/pack/commits/HEAD") {
    return Response.json({ sha });
  }
  if (target === `https://codeload.github.com/example/pack/tar.gz/${sha}`) {
    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= tarball.length) return controller.close();
        controller.enqueue(tarball.subarray(offset, offset + 65_536));
        offset += 65_536;
      },
    });
    return new Response(body, { headers: { "content-type": "application/x-gzip" } });
  }
  const api = /^https:\/\/api\.github\.com\/repos\/example\/([^/]+)\/(.*)$/.exec(target);
  if (api) {
    const repo = repos.get(api[1]);
    if (repo) {
      if (api[2] === "commits/HEAD") return Response.json({ sha });
      if (api[2] === `git/tags/${tagObject}`)
        return Response.json({ object: { sha: older, type: "commit" } });
      if (api[2].startsWith("tags?")) {
        const params = new URLSearchParams(api[2].slice(5));
        const size = Number(params.get("per_page"));
        const at = (Number(params.get("page")) - 1) * size;
        return Response.json(
          Object.entries(repo.tags)
            .slice(at, at + size)
            .map(([name, sha]) => ({ name, commit: { sha } })),
        );
      }
      const prefix = /^git\/matching-refs\/tags(?:\/(.*))?$/.exec(api[2]);
      if (prefix) {
        return Response.json(
          Object.entries(repo.tags)
            .filter(([ref]) => !prefix[1] || ref.startsWith(decodeURIComponent(prefix[1])))
            .map(([ref, sha]) => ({ ref: `refs/tags/${ref}`, object: { sha, type: "commit" } })),
        );
      }
      if (api[2].startsWith("git/matching-refs/heads/")) return Response.json([]);
    }
  }
  const download = /^https:\/\/codeload\.github\.com\/example\/([^/]+)\/tar\.gz\//.exec(target);
  const repo = download && repos.get(download[1]);
  if (repo) {
    if (download[1] === "tagged") taggedDownloads++;
    return new Response(archive(repo.files));
  }
  return new Response("not found", { status: 404 });
};

const fetcher = createGithubPackageFetcher({ fetch: fakeGithub });

const whole = await fetcher.fetchTree({ url }, createFetchBudget());
assert.equal(whole.commit, sha);
assert.equal(Object.keys(whole.files).length, FILES);
console.log(`unlimited: ${FILES} files at ${sha.slice(0, 7)}`);

function tickingClock(): () => number {
  let ms = 0;
  return () => {
    ms += 1000;
    return ms;
  };
}

const trips: [string, Partial<FetchLimits>][] = [
  ["download", { downloadBytes: 100_000 }],
  ["expanded", { expandedBytes: 1_000_000 }],
  ["entries", { entries: 100 }],
  ["wall-time", {}],
];

for (const [name, limits] of trips) {
  const budget = createFetchBudget(
    { ...FETCH_LIMITS, ...limits },
    name === "wall-time" ? tickingClock() : Date.now,
  );
  const error = await fetcher.fetchTree({ url }, budget).then(
    () => undefined,
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof FetchBudgetError, `${name}: expected a budget error, got ${error}`);
  assert.equal(error.budget, name);
  const used = budget.used();
  assert.ok(used.downloadBytes > 0, `${name}: tripped before the download started`);
  assert.ok(used.downloadBytes < tarball.length, `${name}: read the whole archive first`);
  console.log(`${name}: ${error.message}`, used);
}

const levelFiles = createInMemoryLevelFiles();
const store = createInMemoryAgentRevisionStore({ threadExists: async () => false });
const catalog = createBoundAgentCatalog({
  store,
  levelFiles,
  builtins: [],
  modelFor: () => undefined,
  offeredModels: [],
  modelUnavailable: () => [],
});
const cache = createPackageFetchCache();
const cached = cache(fetcher, "writer-one");
const userId = "writer";
const projectId = "project";
const source = (repo: string) => `https://github.com/example/${repo}`;
const before = await levelFiles.read({ level: "project", userId, projectId });
const inspect = (repo: string, plugin?: string) =>
  catalog.inspectImport({
    fetcher: cached,
    userId,
    request: {
      url: source(repo),
      level: "project",
      projectId,
      ...(plugin && { hint: { plugin } }),
    },
  });
const tagged = await inspect("tagged");
assert.ok(tagged.ok);
assert.deepEqual(tagged.pin, { commit: latest, ref: "v2.10.0", path: "" });
assert.deepEqual(
  tagged.items.map(({ sourcePath }) => sourcePath),
  [one, two],
);
assert.deepEqual(
  tagged.leftOut.map(({ path, reason }) => [path, reason]),
  [
    ["name~abcde", "unstable-path"],
    ["r@live/x", "unstable-path"],
    ["trailing /keep.txt", "unstable-path"],
  ],
);
assert.deepEqual(await levelFiles.read({ level: "project", userId, projectId }), before);
assert.equal((await store.readSaved({ projectId })).length, 0);

let writes = Promise.resolve();
const runWrite = <T,>(operation: () => Promise<T>) => {
  const next = writes.then(operation);
  writes = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
};
async function bring(
  repo: string,
  review: Extract<Awaited<ReturnType<typeof inspect>>, { ok: true }>,
  level: "project" | "user",
  selection?: string[],
  plugin?: string,
) {
  const result = await catalog.importPackage({
    fetcher: cached,
    userId,
    request: {
      url: source(repo),
      pin: review.pin,
      level,
      selection,
      ...(level === "project" && { projectId }),
      ...(plugin && { hint: { plugin } }),
    },
    runWrite,
  });
  assert.ok(result.ok);
  assert.equal(result.packages.length, 1);
  return result.packages[0];
}

levelFiles.write("project", "packages/tagged/handmade.md", "Writer's file");
const first = await bring("tagged", tagged, "project", [one]);
assert.equal(first.folder, "packages/tagged (2)/");
assert.equal(first.outcome.outcome, "saved");
const savedFirst = await levelFiles.read({ level: "project", userId, projectId });
assert.equal(savedFirst.files[first.folder + one], skill("one"));
assert.equal(savedFirst.files[first.folder + two], undefined);
assert.equal(savedFirst.files[`${first.folder}skills/two/extra.txt`], undefined);
assert.equal(savedFirst.files["packages/tagged/handmade.md"], "Writer's file");

const [again, expanded] = await Promise.all([
  bring("tagged", tagged, "project", [one]),
  bring("tagged", tagged, "project", [two]),
]);
assert.equal(again.folder, first.folder);
assert.equal(expanded.folder, first.folder);
const final = await levelFiles.read({ level: "project", userId, projectId });
assert.equal(final.files[first.folder + two], skill("two"));
assert.equal(final.files[`${first.folder}skills/two/extra.txt`], "payload");
const record = readImportRecord(final.files[`${first.folder}import.toml`]);
assert.ok("record" in record);
assert.deepEqual(record.record.items, [one, two]);
assert.equal(record.record.version, undefined);
assert.equal(record.record.taken.version, "v2.10.0");
assert.deepEqual(
  (await store.readSaved({ projectId })).map(({ folder }) => folder),
  [first.folder],
);
assert.deepEqual(
  (await catalog.files(userId, { projectId })).packages.find(
    ({ folder }) => folder === first.folder,
  )?.import,
  {
    title: "tagged",
    url: source("tagged"),
    version: "v2.10.0",
    commit: latest,
    chosen: true,
    requiredBy: [],
  },
);
const baseline = await store.readSourceByDigest("upstream", record.record.taken.baseline ?? "");
assert.ok(baseline);
assert.deepEqual(
  baseline.files,
  Object.fromEntries(
    Object.entries(final.files)
      .filter(([path]) => path.startsWith(first.folder) && !path.endsWith("/import.toml"))
      .map(([path, text]) => [path.slice(first.folder.length), text]),
  ),
);
assert.equal(taggedDownloads, 1);
await cache(fetcher, "writer-two").fetchTree(
  { url: source("tagged"), pin: tagged.pin },
  createFetchBudget(),
);
assert.equal(taggedDownloads, 2);
console.log(
  "inspect selected v2.10.0 without writes; pinned Import reused the credential's cached tree",
);
console.log(
  "project Import kept a hand-made folder, converged on one package, and added the second skill",
);

const other = await inspect("other");
assert.ok(other.ok);
assert.deepEqual(other.taken, [{ kind: "skill", name: "one" }]);
const homeImports = await Promise.all([
  bring("tagged", tagged, "user", [one]),
  bring("tagged", tagged, "user", [two]),
]);
assert.deepEqual(
  homeImports.map(({ folder }) => folder),
  ["packages/tagged/", "packages/tagged/"],
);
assert.deepEqual(
  (await store.readSaved({ userId })).map(({ folder }) => folder),
  ["packages/tagged/"],
);
assert.deepEqual((await catalog.userSkills(userId, {})).map(({ slug }) => slug).sort(), [
  "one",
  "two",
]);
console.log("two concurrent first Imports into Home published one package with both skills");

for (const [repo, path, text] of [
  ["readme", "README.md", readme],
  ["later", "mars.toml", newer],
  ["broken", "mars.toml", broken],
]) {
  const review = await inspect(repo);
  assert.ok(review.ok);
  assert.deepEqual(review.items, []);
  assert.ok(
    review.findings.some(({ severity, file }) => severity === "error" && file === "mars.toml"),
  );
  const result = await bring(repo, review, "user");
  const live = await levelFiles.read({ level: "user", userId });
  assert.equal(live.files[result.folder + path], text);
  assert.equal(result.outcome.outcome, "unchanged");
  assert.deepEqual(
    result.outcome.findings.filter(({ file }) => file === "mars.toml"),
    review.findings.filter(({ file }) => file === "mars.toml"),
  );
}
console.log(
  "README-only, newer-schema and broken-manifest packages landed unsaved with Save findings",
);

const market = await inspect("market", "here");
assert.ok(market.ok);
assert.deepEqual(
  market.items.map(({ sourcePath }) => sourcePath),
  [one],
);
const marketResult = await bring("market", market, "user", undefined, "here");
const marketFiles = (await levelFiles.read({ level: "user", userId })).files;
assert.equal(marketFiles[`${marketResult.folder}note.txt`], "package's own text");
assert.equal(marketFiles[marketResult.folder + one], skill("one"));
assert.ok(
  Object.keys(marketFiles).every((path) => !path.startsWith(`${marketResult.folder}plugins/`)),
);
console.log("marketplace Import scoped the tree and kept the selected plugin's own text");
assert.equal((await inspect("missing")).ok, false);

const manifest = (name: string) => `[package]\nname = "${name}"\nversion = "1.0.0"\nschema = 1\n`;
const declares = (name: string, repo: string, range: string, skills: string[], subpath = "") =>
  `[dependencies.${name}]\nurl = "${source(repo)}"\nversion = "${range}"\nskills = ${JSON.stringify(skills)}\n` +
  (subpath ? `subpath = "${subpath}"\n` : "");
const cSkill = "skills/third/SKILL.md";
const cOwnSkill = "skills/fourth/SKILL.md";
repos.set(
  "base",
  fakeRepo(
    {
      "nested/mars.toml": manifest("base"),
      [`nested/${one}`]: skill("one"),
      [`nested/${two}`]: skill("two"),
    },
    {
      ...Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`nightly-${index}`, sha])),
      "v1.0.0": older,
      "v2.0.0": latest,
    },
  ),
);
repos.set("spare", fakeRepo({ "mars.toml": manifest("spare"), [cSkill]: skill("third") }));
repos.set(
  "a",
  fakeRepo({ "mars.toml": manifest("a") + declares("base", "base", "^1", ["one"], "nested") }),
);
repos.set(
  "b",
  fakeRepo({ "mars.toml": manifest("b") + declares("base", "base", "^1", ["two"], "nested") }),
);
repos.set(
  "conflict",
  fakeRepo({
    "mars.toml": manifest("conflict") + declares("base", "base", "^2", ["two"], "nested"),
  }),
);
repos.set(
  "c",
  fakeRepo({
    "mars.toml": manifest("c") + declares("spare", "spare", "*", ["third"]),
    [cOwnSkill]: skill("fourth"),
  }),
);
repos.set(
  "gone",
  fakeRepo({ "mars.toml": manifest("gone") + declares("vanished", "vanished", "*", ["one"]) }),
);

const requests: string[] = [];
const tracing = createGithubPackageFetcher({
  fetch: (url, init) => {
    requests.push(String(url));
    return fakeGithub(url, init);
  },
});
assert.equal(await tracing.resolveRef(source("base"), tagObject, createFetchBudget()), older);
const reviewDeps = async (url: string, projectId: string) => {
  const review = await catalog.inspectImport({
    fetcher: tracing,
    userId,
    request: { projectId, url, level: "project" },
  });
  assert.ok(review.ok);
  return review;
};
const depsImport = async (repo: string, projectId = "dependencies") => {
  const url = source(repo);
  const review = await reviewDeps(url, projectId);
  const result = await catalog.importPackage({
    fetcher: tracing,
    userId,
    request: { projectId, url, level: "project", pin: review.pin },
    runWrite,
  });
  assert.ok(result.ok);
  return { review, packages: result.packages };
};
const userReview = await reviewDeps(source("c"), "empty-project");
assert.deepEqual(userReview.dependencies, [{ name: "spare", title: "spare" }]);
const homeC = await catalog.importPackage({
  fetcher: tracing,
  userId,
  request: { url: source("c"), level: "user", pin: userReview.pin },
  runWrite,
});
assert.ok(homeC.ok);
assert.deepEqual(
  homeC.packages.map(({ folder }) => folder),
  ["packages/c/", "packages/spare/"],
);
const recheckedHome = await catalog.inspectImport({
  fetcher: tracing,
  userId,
  request: { url: source("c"), projectId: "empty-project", level: "user" },
});
assert.ok(recheckedHome.ok);
assert.deepEqual(
  { taken: recheckedHome.taken, dependencies: recheckedHome.dependencies },
  { taken: [], dependencies: [] },
);
console.log("Inspect at the user level excludes its own names and dependencies already there");

const projectFiles = async (projectId = "dependencies") =>
  (await levelFiles.read({ level: "project", userId, projectId })).files;
const firstDeps = await depsImport("a");
assert.deepEqual(firstDeps.review.dependencies, [{ name: "base", title: "base" }]);
assert.deepEqual(
  firstDeps.packages.map(({ folder }) => folder),
  ["packages/a/", "packages/base/"],
);
assert.equal((await projectFiles())[`packages/base/${one}`], skill("one"));
assert.equal((await projectFiles())[`packages/base/${two}`], undefined);
assert.ok(requests.some((url) => url.endsWith("/base/tags?per_page=100&page=2")));
assert.ok(
  !firstDeps.packages[0].outcome.findings.some(({ code }) => code === "flow.dependency-missing"),
);

requests.length = 0;
const expandedDeps = await depsImport("b");
assert.deepEqual(expandedDeps.review.dependencies, []);
assert.deepEqual(
  expandedDeps.packages.map(({ folder }) => folder),
  ["packages/b/", "packages/base/"],
);
assert.equal((await projectFiles())[`packages/base/${two}`], skill("two"));
assert.ok(requests.every((url) => !url.includes("/example/a/")));
const statuses = (await catalog.files(userId, { projectId: "dependencies" })).packages;
assert.deepEqual(statuses.find(({ folder }) => folder === "packages/base/")?.import?.requiredBy, [
  "a",
  "b",
]);
assert.equal(statuses.find(({ folder }) => folder === "packages/base/")?.import?.chosen, false);
assert.equal(statuses.filter(({ import: item }) => item?.title === "base").length, 1);
console.log(
  "A installed only Base/one from a nested repository path; B added only Base/two without fetching A",
);

const conflict = await depsImport("conflict");
assert.deepEqual(
  conflict.packages.map(({ folder }) => folder),
  ["packages/conflict/"],
);
const conflictWarnings = conflict.packages[0].outcome.findings.filter(
  ({ code }) => code === "flow.dependency-unresolved",
);
assert.equal(conflictWarnings.length, 1);
assert.equal(conflictWarnings[0].file, "import.toml");
assert.equal(conflictWarnings[0].severity, "warning");
const afterConflict = await depsImport("c");
assert.deepEqual(
  afterConflict.packages.map(({ folder }) => folder),
  ["packages/c/", "packages/spare/"],
);
assert.equal((await projectFiles())[`packages/spare/${cSkill}`], skill("third"));
console.log(
  "a conflicting import landed with one unresolved Warning; C still installed its unrelated dependency",
);

const gone = await depsImport("gone");
assert.deepEqual(
  gone.packages.map(({ folder }) => folder),
  ["packages/gone/"],
);
assert.ok(
  gone.packages[0].outcome.findings.some(({ code }) => code === "flow.dependency-unresolved"),
);
assert.ok(gone.packages[0].outcome.findings.some(({ code }) => code === "flow.dependency-missing"));
console.log("a missing dependency repository left the import's own files with a Warning");

const chosenBase = await depsImport("base/tree/v1.0.0/nested");
assert.deepEqual(
  chosenBase.packages.map(({ folder }) => folder),
  ["packages/base/"],
);
assert.equal(
  (await catalog.files(userId, { projectId: "dependencies" })).packages.find(
    ({ folder }) => folder === "packages/base/",
  )?.import?.chosen,
  true,
);
console.log("choosing Base directly promoted the same folder");

levelFiles.remove("project", "packages/base/import.toml");
const hand = await depsImport("a");
assert.deepEqual(
  hand.packages.map(({ folder }) => folder),
  ["packages/a/"],
);
assert.deepEqual(hand.review.dependencies, []);
assert.ok(
  !hand.packages[0].outcome.findings.some(({ code }) => code === "flow.dependency-missing"),
);
assert.equal((await projectFiles())["packages/base/mars.toml"], manifest("base"));
assert.equal((await projectFiles())["packages/base/import.toml"], undefined);
assert.ok(
  Object.keys(await projectFiles()).every((path) => !path.startsWith("packages/base (2)/")),
);
console.log("a hand-made Base satisfied the name without being overwritten or duplicated");
