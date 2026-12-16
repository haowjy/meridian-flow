import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { gzipSync } from "node:zlib";
import {
  readImportRecord,
  writeImportRecord,
} from "../../../../apps/server/server/domains/packages/domain/import/import-record.js";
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
const skill = (name: string) => `---\nname: ${name}\ndescription: Use ${name}.\n---\n\n# ${name}\n`;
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
        "skills/two/trailing /keep.txt": "not a stable path",
        "skills/two/name~abcde": "not a stable path",
        "skills/two/r@live/x": "not a stable path",
        LICENSE: "MIT\n",
        "README.md": "repo readme\n",
        "docs/guide.md": "repo docs\n",
        "docs/LICENSE.md": "nested license\n",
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
      "plugins/here/skills/one/note.txt": "skill's own text",
      "plugins/here/note.txt": "package's own text",
      "plugins/there/skills/two/SKILL.md": skill("two"),
    }),
  ],
]);
let taggedDownloads = 0;
const versions = new Map<string, Record<string, string>>();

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
  const download = /^https:\/\/codeload\.github\.com\/example\/([^/]+)\/tar\.gz\/(.+)$/.exec(
    target,
  );
  const repo = download && repos.get(download[1]);
  if (repo) {
    if (download[1] === "tagged") taggedDownloads++;
    return new Response(archive(versions.get(`${download[1]}/${download[2]}`) ?? repo.files));
  }
  return new Response("not found", { status: 404 });
};

const fetcher = createGithubPackageFetcher({ fetch: fakeGithub });

const whole = await fetcher.fetchTree(
  { url, revision: { commit: sha, path: "" } },
  createFetchBudget(),
);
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
  const error = await fetcher.fetchTree({ url, revision: { commit: sha, path: "" } }, budget).then(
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
assert.deepEqual(tagged.revision, { commit: latest, version: "v2.10.0", path: "" });
assert.deepEqual(
  tagged.items.map(({ sourcePath }) => sourcePath),
  [one, two],
);
assert.deepEqual(
  tagged.leftOut.map(({ path, reason }) => [path, reason]),
  [
    ["docs/guide.md", "unowned"],
    ["docs/LICENSE.md", "unowned"],
    ["README.md", "unowned"],
    ["skills/two/name~abcde", "unstable-path"],
    ["skills/two/r@live/x", "unstable-path"],
    ["skills/two/trailing /keep.txt", "unstable-path"],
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
  const result = (
    await catalog.importPackage({
      fetcher: cached,
      userId,
      request: {
        url: source(repo),
        revision: review.revision,
        level,
        selection,
        ...(level === "project" && { projectId }),
        ...(plugin && { hint: { plugin } }),
      },
      runWrite,
    })
  ).response;
  assert.ok(result.ok);
  return {
    outcome: result.status === "imported" ? result.packages[0].outcome : undefined,
    textFiles: result.status === "imported" ? result.packages[0].textFiles : undefined,
    folder: result.folder,
    status: result.status,
  };
}

const packagePaths = (files: Record<string, string>, folder: string) =>
  Object.keys(files)
    .filter((path) => path.startsWith(folder))
    .map((path) => path.slice(folder.length))
    .sort();

levelFiles.write("project", "packages/tagged/handmade.md", "Writer's file");
const first = await bring("tagged", tagged, "project", [one]);
assert.equal(first.folder, "packages/tagged (2)/");
assert.equal(first.outcome?.outcome, "saved");
const savedFirst = await levelFiles.read({ level: "project", userId, projectId });
assert.deepEqual(packagePaths(savedFirst.files, first.folder), [
  "LICENSE",
  "import.toml",
  "mars.toml",
  one,
]);
assert.equal(savedFirst.files[first.folder + one], skill("one"));
assert.equal(savedFirst.files[`${first.folder}LICENSE`], "MIT\n");
assert.equal(savedFirst.files["packages/tagged/handmade.md"], "Writer's file");

const [again, expanded] = await Promise.all([
  bring("tagged", tagged, "project", [one]),
  bring("tagged", tagged, "project", [two]),
]);
assert.equal(again.folder, first.folder);
assert.equal(expanded.folder, first.folder);
const final = await levelFiles.read({ level: "project", userId, projectId });
assert.deepEqual(packagePaths(final.files, first.folder), [
  "LICENSE",
  "import.toml",
  "mars.toml",
  one,
  two,
  "skills/two/extra.txt",
]);
assert.equal(final.files[first.folder + two], skill("two"));
assert.equal(final.files[`${first.folder}skills/two/extra.txt`], "payload");
const record = readImportRecord(final.files[`${first.folder}import.toml`]);
assert.ok("record" in record);
assert.deepEqual(record.record.items, [one, two]);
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
    deleted: [],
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
  { url: source("tagged"), revision: tagged.revision },
  createFetchBudget(),
);
assert.equal(taggedDownloads, 2);
console.log(
  "inspect selected v2.10.0 without writes; reviewed Import reused the credential's cached tree",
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
assert.equal((await catalog.userSkills(userId, {})).length, 2);
assert.ok(homeImports.some(({ status }) => status === "updated"));
const homeFiles = await levelFiles.read({ level: "user", userId });
assert.equal(homeFiles.files[`packages/tagged/${one}`], skill("one"));
assert.equal(homeFiles.files[`packages/tagged/${two}`], skill("two"));
console.log(
  "concurrent first and repeat Imports into Home installed one package and published the added skill",
);

const readmeReview = await inspect("readme");
assert.ok(readmeReview.ok);
assert.deepEqual(readmeReview.items, []);
assert.deepEqual(readmeReview.findings, []);
const readmeResult = await bring("readme", readmeReview, "user");
const readmeLive = await levelFiles.read({ level: "user", userId });
assert.deepEqual(packagePaths(readmeLive.files, readmeResult.folder), ["README.md", "import.toml"]);
assert.equal(readmeLive.files[`${readmeResult.folder}README.md`], readme);
assert.equal(readmeResult.outcome?.outcome, "unchanged");
assert.deepEqual(readmeResult.outcome?.findings, []);
assert.deepEqual(readmeResult.textFiles, ["README.md"]);

for (const [repo, path, text] of [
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
  assert.equal(result.outcome?.outcome, "unchanged");
  assert.equal(result.textFiles, undefined);
  assert.deepEqual(
    result.outcome?.findings.filter(({ file }) => file === "mars.toml"),
    review.findings.filter(({ file }) => file === "mars.toml"),
  );
}
console.log(
  "README-only landed as plain text without manifest errors; newer-schema and broken-manifest packages landed unsaved with Save findings",
);

const market = await inspect("market", "here");
assert.ok(market.ok);
assert.deepEqual(
  market.items.map(({ sourcePath }) => sourcePath),
  [one],
);
const marketResult = await bring("market", market, "user", undefined, "here");
const marketFiles = (await levelFiles.read({ level: "user", userId })).files;
assert.deepEqual(packagePaths(marketFiles, marketResult.folder), [
  "import.toml",
  "mars.toml",
  one,
  "skills/one/note.txt",
]);
assert.equal(marketFiles[`${marketResult.folder}skills/one/note.txt`], "skill's own text");
assert.equal(marketFiles[`${marketResult.folder}note.txt`], undefined);
assert.equal(marketFiles[marketResult.folder + one], skill("one"));
assert.ok(
  Object.keys(marketFiles).every((path) => !path.startsWith(`${marketResult.folder}plugins/`)),
);
console.log(
  "marketplace Import scoped the tree, kept the selected skill folder, and dropped non-item files",
);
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
    "mars.toml": manifest("conflict") + declares("base", "spare", "^2", ["two"], "nested"),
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
    request: { projectId, url, level: "project", keepLevel: true },
  });
  assert.ok(review.ok);
  return review;
};
const depsImport = async (repo: string, projectId = "dependencies") => {
  const url = source(repo);
  const review = await reviewDeps(url, projectId);
  const result = (
    await catalog.importPackage({
      fetcher: tracing,
      userId,
      request: { projectId, url, level: "project", revision: review.revision },
      runWrite,
    })
  ).response;
  assert.ok(result.ok);
  return { review, ...result };
};
const userReview = await reviewDeps(source("c"), "empty-project");
assert.deepEqual(userReview.dependencies, [
  {
    name: "spare",
    title: "spare",
    url: "github.com/example/spare",
    items: [{ kind: "skill", name: "third", description: "Use third." }],
  },
]);
const homeC = (
  await catalog.importPackage({
    fetcher: tracing,
    userId,
    request: { url: source("c"), level: "user", revision: userReview.revision },
    runWrite,
  })
).response;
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
assert.equal(firstDeps.status, "imported");
assert.deepEqual(firstDeps.review.dependencies, [
  {
    name: "base",
    title: "base",
    url: "github.com/example/base",
    version: "v2.0.0",
    items: [{ kind: "skill", name: "one", description: "Use one." }],
  },
]);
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
assert.equal(conflict.status, "imported");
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
assert.equal(gone.status, "imported");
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
assert.equal(chosenBase.folder, "packages/base/");
assert.equal(
  (await catalog.files(userId, { projectId: "dependencies" })).packages.find(
    ({ folder }) => folder === "packages/base/",
  )?.import?.chosen,
  true,
);
console.log("choosing Base directly promoted the same folder");

levelFiles.remove("project", "packages/base/import.toml");
const hand = await depsImport("a");
assert.equal(hand.folder, "packages/a/");
assert.deepEqual(hand.review.dependencies, []);
assert.equal((await projectFiles())["packages/base/mars.toml"], manifest("base"));
assert.equal((await projectFiles())["packages/base/import.toml"], undefined);
assert.ok(
  Object.keys(await projectFiles()).every((path) => !path.startsWith("packages/base (2)/")),
);
console.log("a hand-made Base satisfied the name without being overwritten or duplicated");

const release = (repo: string, version: string, commit: string, files: Record<string, string>) => {
  const entry = repos.get(repo) ?? fakeRepo({});
  entry.tags[version] = commit;
  versions.set(`${repo}/${commit}`, files);
  repos.set(repo, entry);
};
const changeFiles = createInMemoryLevelFiles();
const changeStore = createInMemoryAgentRevisionStore({ threadExists: async () => false });
const changeCatalog = createBoundAgentCatalog({
  store: changeStore,
  levelFiles: changeFiles,
  builtins: [],
  modelFor: () => undefined,
  offeredModels: [],
  modelUnavailable: () => [],
});
const scope = { level: "project", projectId } as const;
const read = async () => (await changeFiles.read({ ...scope, userId })).files;
const take = async (repo: string, hint?: { plugin: string }) => {
  const request = { ...scope, url: source(repo), hint };
  const review = await changeCatalog.inspectImport({ fetcher: tracing, userId, request });
  assert.ok(review.ok);
  const { response: result } = await changeCatalog.importPackage({
    fetcher: tracing,
    userId,
    request: { ...request, revision: review.revision },
    runWrite,
  });
  assert.ok(result.ok);
  return result.folder;
};
const inverses = new Map<
  string,
  NonNullable<Awaited<ReturnType<typeof changeCatalog.updateImport>>["inverse"]>
>();
function remember(
  folder: string,
  { response, inverse }: Awaited<ReturnType<typeof changeCatalog.updateImport>>,
) {
  if (inverse) inverses.set(folder, inverse);
  return response;
}
const update = async (folder: string) =>
  remember(
    folder,
    await changeCatalog.updateImport({
      fetcher: tracing,
      userId,
      request: { ...scope, folder },
      runWrite,
    }),
  );
const undo = async (folder: string) => {
  const inverse = inverses.get(folder);
  assert.ok(inverse);
  inverses.delete(folder);
  return changeCatalog.undoPackage(userId, scope, inverse);
};
const recordAt = async (folder: string) => {
  const result = readImportRecord((await read())[`${folder}import.toml`]);
  assert.ok("record" in result);
  return result.record;
};
const packageStatus = async (folder: string) =>
  (await changeCatalog.files(userId, { projectId })).packages.find((row) => row.folder === folder);

const formatPath = "skills/format-only/SKILL.md";
const canonicalSkill = `${skill("format-only")}\n| A | B |\n| - | - |\n| First | Second |\n`;
const formatManifest = manifest("format-only");
release("format-only", "v1.0.0", older, {
  "mars.toml": formatManifest,
  [formatPath]: canonicalSkill.replace("\n---\n\n", "\n---\n").replace("| - | - |", "|---|---|"),
});
const formatFolder = await take("format-only");
const originalFormat = await recordAt(formatFolder);
assert.equal((await read())[formatFolder + formatPath], canonicalSkill);
release("format-only", "v2.0.0", latest, {
  "mars.toml": formatManifest,
  [formatPath]: canonicalSkill,
});
const formatUpdate = await update(formatFolder);
assert.ok(formatUpdate.ok && formatUpdate.status === "updated");
assert.deepEqual(formatUpdate.packages[0].replaced, []);
const formatted = await recordAt(formatFolder);
assert.equal(formatted.taken.commit, latest);
assert.equal(formatted.taken.baseline, originalFormat.taken.baseline);
changeFiles.write(
  "project",
  `${formatFolder}import.toml`,
  writeImportRecord({
    ...formatted,
    taken: { ...formatted.taken, translator: "test-prior-translator" },
  }),
);
const retake = await update(formatFolder);
assert.ok(retake.ok && retake.status === "updated");
assert.deepEqual(retake.packages[0].replaced, []);
assert.equal((await recordAt(formatFolder)).taken.translator, formatted.taken.translator);
assert.equal((await read())[formatFolder + formatPath], canonicalSkill);
console.log(
  "Formatting-only Update advanced the baseline without replacing the room; a translator change retook the same commit",
);

const pathFor = (name: string) => `skills/${name}/SKILL.md`;
const paths = Object.fromEntries(
  [
    "untouched",
    "replace",
    "edit",
    "stay-deleted",
    "create",
    "create-edit",
    "collision",
    "delete",
    "remove-edited",
    "writer-only",
    "matches-next",
    "matches-new",
  ].map((name) => [name, pathFor(name)]),
);
function revision(names: string[], changed: string[] = []) {
  return Object.fromEntries(
    names.map((name) => [
      paths[name],
      skill(name) + (changed.includes(name) ? "\nUpstream changed.\n" : ""),
    ]),
  );
}
const v1: Record<string, string> = {
  "mars.toml": manifest("updating"),
  ...revision([
    "untouched",
    "replace",
    "edit",
    "stay-deleted",
    "delete",
    "remove-edited",
    "matches-next",
  ]),
};
const v2: Record<string, string> = {
  "mars.toml": v1["mars.toml"],
  ...revision(
    [
      "untouched",
      "replace",
      "edit",
      "stay-deleted",
      "create",
      "create-edit",
      "collision",
      "matches-next",
      "matches-new",
    ],
    ["replace", "edit", "stay-deleted", "matches-next"],
  ),
};
release("updating", "v1.0.0", older, v1);
const folder = await take("updating");
const firstRecord = await recordAt(folder);
const savedBefore = (await changeStore.readSaved({ projectId })).find(
  (row) => row.folder === folder,
);
assert.ok(savedBefore);
const write = (path: string, text: string) => changeFiles.write(scope.level, folder + path, text);
const remove = (path: string) => changeFiles.remove(scope.level, folder + path);
write(paths.edit, `${v1[paths.edit]}Writer's edit\n`);
write(paths["remove-edited"], `${v1[paths["remove-edited"]]}Keep me\n`);
write(paths.collision, `${skill("collision")}Writer's file\n`);
write(paths["writer-only"], skill("writer-only"));
write(paths["matches-next"], v2[paths["matches-next"]]);
write(paths["matches-new"], v2[paths["matches-new"]]);
remove(paths["stay-deleted"]);
const beforeUpdate = await read();
release("updating", "v2.0.0", latest, v2);
const updated = await update(folder);
assert.ok(updated.ok && updated.status === "updated", JSON.stringify(updated));
assert.deepEqual(updated.packages, [
  {
    folder,
    change: "updated",
    replaced: [paths.replace],
    created: [paths["create-edit"], paths.create],
    deleted: [paths.delete],
    keptEdited: [paths.edit],
    keptDeleted: [paths["stay-deleted"]],
    keptNewCollision: [paths.collision],
    keptUpstreamRemoved: [paths["remove-edited"]],
    skipped: [],
  },
]);
const after = await read();
for (const name of [
  "untouched",
  "edit",
  "collision",
  "remove-edited",
  "writer-only",
  "matches-next",
  "matches-new",
])
  assert.equal(after[folder + paths[name]], beforeUpdate[folder + paths[name]]);
for (const name of ["replace", "create", "create-edit"])
  assert.equal(after[folder + paths[name]], v2[paths[name]]);
for (const name of ["stay-deleted", "delete"]) assert.equal(after[folder + paths[name]], undefined);
const rows = await changeCatalog.files(userId, { projectId });
const statusOf = (name: string) =>
  rows.files.find(({ path }) => path === folder + paths[name])?.upstream;
assert.equal(statusOf("replace"), "same");
assert.equal(statusOf("edit"), "edited");
assert.equal(statusOf("writer-only"), "added");
assert.deepEqual((await packageStatus(folder))?.import?.deleted, [paths["stay-deleted"]]);
assert.equal((await packageStatus(folder))?.state, "unsaved");
const published = (await changeStore.readSaved({ projectId })).find((row) => row.folder === folder);
assert.ok(published?.packageRevisionId);
const { [paths.delete]: _removed, ...kept } = v1;
assert.deepEqual((await changeStore.readSource(published.packageRevisionId))?.files, {
  ...kept,
  [paths.replace]: v2[paths.replace],
  [paths.create]: v2[paths.create],
  [paths["create-edit"]]: v2[paths["create-edit"]],
  "import.toml": after[`${folder}import.toml`],
});
assert.deepEqual(
  await changeCatalog.upstreamFile(userId, { ...scope, path: folder + paths.edit }),
  {
    text: v2[paths.edit],
    commit: latest,
    version: "v2.0.0",
  },
);
assert.equal(
  (await changeCatalog.upstreamFile(userId, { ...scope, path: folder + paths["writer-only"] }))
    .text,
  null,
);
assert.equal(
  (await changeCatalog.upstreamFile(userId, { ...scope, path: `${folder}import.toml` })).text,
  null,
);
assert.deepEqual(await update(folder), { ok: true, status: "up-to-date", folder, packages: [] });
assert.deepEqual(await read(), after);
console.log(
  "Update matched all eight file rules, exposed upstream state and wrote nothing on a second Update",
);

const replacementEdit = v2[paths.replace].replace(
  "description: Use replace.",
  "description: Writer changed this.",
);
const creationEdit = `${v2[paths["create-edit"]]}Writer edited the new file\n`;
write(paths.replace, replacementEdit);
write(paths["create-edit"], creationEdit);
assert.equal((await undo(folder)).kept, 1);
const undone = await read();
assert.equal(
  undone[folder + paths.replace],
  v1[paths.replace].replace("description: Use replace.", "description: Writer changed this."),
);
assert.equal(undone[folder + paths.create], undefined);
assert.equal(undone[folder + paths["create-edit"]], creationEdit);
assert.equal(undone[folder + paths.delete], v1[paths.delete]);
assert.equal(undone[folder + paths.edit], after[folder + paths.edit]);
assert.deepEqual(await recordAt(folder), firstRecord);
assert.equal(
  (await changeStore.readSaved({ projectId })).find((row) => row.folder === folder)
    ?.packageRevisionId,
  savedBefore.packageRevisionId,
);

console.log("Undo restored the previous baseline and kept edits made before and after Update");

write(
  "import.toml",
  writeImportRecord({ ...firstRecord, taken: { ...firstRecord.taken, baseline: "gone" } }),
);
const missingBefore = await read();
const missing = await update(folder);
assert.ok(missing.ok && missing.status === "updated", JSON.stringify(missing));
for (const [file, text] of Object.entries(missingBefore)) {
  if (file.startsWith(folder) && file !== `${folder}import.toml`)
    assert.equal((await read())[file], text);
}
assert.equal((await undo(folder)).kept, 0);
assert.deepEqual(await read(), missingBefore);
assert.ok((await update(folder)).ok);
changeFiles.write(
  scope.level,
  "packages/z-copy/import.toml",
  missingBefore[`${folder}import.toml`],
);
const duplicate = await update("packages/z-copy/");
assert.ok(duplicate.ok);
changeFiles.write(scope.level, "packages/bad/import.toml", "[malformed");
const unreadable = await update("packages/bad/");
assert.ok(!unreadable.ok && unreadable.error.code === "import_unreadable");
console.log(
  "Missing baselines preserved text; copied records can update, and malformed records return errors",
);

release("typing", "v1.0.0", older, {
  "mars.toml": manifest("typing"),
  [one]: "The old opening.\nThe old ending.\n",
});
const typingFolder = await take("typing");
release("typing", "v2.0.0", latest, {
  "mars.toml": manifest("typing"),
  [one]: "The old opening.\nA new ending.\n",
});
let typingAttempts = 0;
const typingUpdate = remember(
  typingFolder,
  await changeCatalog.updateImport({
    fetcher: tracing,
    userId,
    request: { ...scope, folder: typingFolder },
    runWrite: (operation) =>
      runWrite(async () => {
        if (++typingAttempts === 1) {
          changeFiles.write(scope.level, "agents/unrelated.md", "An unrelated edit.\n");
          changeFiles.write(
            scope.level,
            typingFolder + one,
            "A writer's opening.\nThe old ending.\n",
          );
        }
        return operation();
      }),
  }),
);
assert.ok(typingUpdate.ok && typingUpdate.status === "updated", JSON.stringify(typingUpdate));
assert.equal(typingAttempts, 1);
assert.equal((await read())["agents/unrelated.md"], "An unrelated edit.\n");
assert.equal((await read())[typingFolder + one], "A writer's opening.\nA new ending.\n");
assert.equal((await undo(typingFolder)).kept, 0);
assert.equal((await read())[typingFolder + one], "A writer's opening.\nThe old ending.\n");
console.log("Update merged typing at the write boundary and Undo kept it");

let graphAttempts = 0;
const { response: graphUpdate } = await changeCatalog.updateImport({
  fetcher: tracing,
  userId,
  request: { ...scope, folder: typingFolder },
  runWrite: (operation) =>
    runWrite(async () => {
      if (++graphAttempts === 1) {
        const path = `${typingFolder}import.toml`;
        changeFiles.write(
          scope.level,
          path,
          `# Writer edited the import record\n${(await read())[path]}`,
        );
      }
      return operation();
    }),
});
assert.ok(graphUpdate.ok && graphUpdate.status === "updated", JSON.stringify(graphUpdate));
assert.equal(graphAttempts, 2);
assert.equal((await recordAt(typingFolder)).taken.commit, latest);
console.log("Update replanned when an import record changed at the write boundary");

const marketplace = repos.get("market");
assert.ok(marketplace);
release("market", "v1.0.0", older, marketplace.files);
const pluginFolder = await take("market", { plugin: "here" });
release("market", "v2.0.0", latest, {
  ...marketplace.files,
  "plugins/here/skills/one/note.txt": "new scoped text",
});
assert.equal((await update(pluginFolder)).ok, true);
assert.equal((await read())[`${pluginFolder}skills/one/note.txt`], "new scoped text");
assert.equal((await read())[`${pluginFolder}note.txt`], undefined);
assert.equal((await recordAt(pluginFolder)).taken.commit, latest);
console.log("Marketplace Update picked the newer tag and kept the same plugin scope");

const shared = (range: string) => declares("shared", "shared", range, ["one"]);
release("shared", "v1.0.0", older, { "mars.toml": manifest("shared"), [one]: skill("one") });
release("old-dep", "v1.0.0", older, {
  "mars.toml": manifest("old-dep"),
  [two]: skill("two"),
  "README.md": "Old dep notes",
});
release("new-dep", "v1.0.0", older, { "mars.toml": manifest("new-dep"), [two]: skill("two") });
release("requester-a", "v1.0.0", older, {
  "mars.toml":
    manifest("requester-a") + shared("^1") + declares("old-dep", "old-dep", "*", ["two"]),
});
release("requester-b", "v1.0.0", older, {
  "mars.toml": manifest("requester-b") + shared("*"),
});
const requester = await take("requester-a");
const otherRequester = await take("requester-b");
changeFiles.write(scope.level, "packages/old-dep/README.md", "Writer's notes");
const dependencyBefore = await read();
release("shared", "v2.0.0", latest, {
  "mars.toml": manifest("shared"),
  [one]: `${skill("one")}v2\n`,
});
release("requester-a", "v2.0.0", latest, {
  "mars.toml":
    manifest("requester-a") + shared("^2") + declares("new-dep", "new-dep", "*", ["two"]),
});
const sharedUpdate = await update(requester);
assert.ok(sharedUpdate.ok && sharedUpdate.status === "updated", JSON.stringify(sharedUpdate));
assert.deepEqual(sharedUpdate.packages.map(({ folder }) => folder).sort(), [
  "packages/new-dep/",
  "packages/old-dep/",
  "packages/requester-a/",
  "packages/shared/",
]);
const sharedRecord = await recordAt("packages/shared/");
assert.equal(sharedRecord.taken.commit, latest);
assert.deepEqual((await packageStatus("packages/shared/"))?.import?.requiredBy, [
  "requester-a",
  "requester-b",
]);
assert.equal((await read())["packages/old-dep/import.toml"], undefined);
assert.equal((await read())["packages/old-dep/README.md"], "Writer's notes");
assert.equal((await read())[`packages/old-dep/${two}`], undefined);
assert.equal((await packageStatus(otherRequester))?.state, "saved");
assert.equal((await undo(requester)).kept, 0);
assert.deepEqual(await read(), dependencyBefore);
console.log(
  "Updating one requester moved the shared dependency once, added and retired dependencies, and undid the whole group",
);

release("blocker", "v1.0.0", older, {
  "mars.toml": manifest("blocker") + declares("shared", "new-dep", "^2", ["one"]),
});
const blocker = await take("blocker");
assert.ok(
  (await packageStatus(blocker))?.findings.some(
    ({ code }) => code === "flow.dependency-unresolved",
  ),
);

release("isolated", "v1.0.0", older, { "mars.toml": manifest("isolated") });
const isolated = await take("isolated");
release("isolated", "v2.0.0", latest, {
  "mars.toml": manifest("isolated") + declares("new-dep", "new-dep", "*", ["two"]),
});
const fallback = await update(isolated);
assert.ok(fallback.ok && fallback.status === "updated", JSON.stringify(fallback));
assert.deepEqual(fallback.packages.map(({ folder }) => folder).sort(), [
  isolated,
  "packages/new-dep/",
]);
assert.equal((await recordAt(isolated)).taken.unresolved, undefined);
assert.equal((await recordAt("packages/shared/")).taken.commit, older);
console.log(
  "An unrelated resolver clash didn't stop Update or move the dependency locked by other requesters",
);
