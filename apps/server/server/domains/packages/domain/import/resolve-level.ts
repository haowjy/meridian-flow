import { parse, stringify, TomlError } from "smol-toml";
import {
  type FetchBudget,
  FetchBudgetError,
  type FetchedTree,
  PackageFetchError,
  type PackageFetcher,
} from "../../ports/package-fetcher.js";
import {
  type Answer,
  agentSlugOf,
  type DependencyEntry,
  type LockedDependency,
  MANIFEST_PATH,
  type Need,
  type ResolvedDependency,
  readPackage,
  resolveGraph,
  selectItems,
  skillSlugOf,
} from "../mars.js";
import { latestRelease } from "./fetch-import.js";
import { IMPORT_TRANSLATOR } from "./import-files.js";
import { chosenImport, type ImportRecord, type ImportTaken } from "./import-record.js";
import { importSource } from "./import-source.js";
import { dependenciesOf, type LevelImport, reachableDependencies } from "./level-imports.js";

import { failImport } from "./write-import-level.js";

type Files = Record<string, string>;

function takenFrom(row: LockedDependency, commit: string, unresolved?: string): ImportTaken {
  const { content, url, version, subpath } = row;
  return {
    url,
    version,
    subpath,
    commit,
    content:
      content?.url && content.commit
        ? { url: content.url, commit: content.commit, subpath: content.subpath || undefined }
        : undefined,
    translator: IMPORT_TRANSLATOR,
    unresolved,
  };
}

export type SelectedRoot = { record: ImportRecord; files: Files };
type Resolved = SelectedRoot & { title: string };
type TreeNeed = Extract<Need, { kind: "tree" }>;
type LevelResolution =
  | { ok: true; packages: Resolved[]; reachable?: Set<string> }
  | ReturnType<typeof failImport>;

const githubUrl = (url: string) => (url.startsWith("https://") ? url : `https://${url}`);
const treeKey = (url: string, commit: string, path: string | null) =>
  JSON.stringify([githubUrl(url), commit, path || null]);

function sameTree(taken: ImportTaken, row: ResolvedDependency) {
  const content = taken.content;
  return (
    treeKey(taken.url ?? "", taken.commit, taken.subpath ?? null) ===
      treeKey(row.url, row.commit, row.subpath) &&
    (!content ||
      (row.content &&
        treeKey(content.url, content.commit, content.subpath ?? null) ===
          treeKey(row.content.url, row.content.commit, row.content.subpath)))
  );
}

const marketplacePath = ".claude-plugin/marketplace.json";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// Only the graph sees these projections. Live files and upstream baselines keep
// the upstream manifest, including selectors another Mars host may honor.
function graphFile(path: string, bytes: Uint8Array) {
  if (path === MANIFEST_PATH) {
    try {
      const manifest = parse(decoder.decode(bytes));
      if (!isRecord(manifest.dependencies)) return bytes;
      for (const entry of Object.values(manifest.dependencies)) {
        if (isRecord(entry)) delete entry.version;
      }
      return encoder.encode(stringify(manifest));
    } catch (error) {
      if (!(error instanceof TomlError)) throw error;
      return bytes; // Mars owns manifest diagnostics.
    }
  }
  if (path === marketplacePath) {
    try {
      const listing: unknown = JSON.parse(decoder.decode(bytes));
      if (!isRecord(listing) || !Array.isArray(listing.plugins)) return bytes;
      for (const plugin of listing.plugins) {
        if (!isRecord(plugin) || !isRecord(plugin.source)) continue;
        delete plugin.source.ref;
        delete plugin.source.sha;
      }
      return encoder.encode(JSON.stringify(listing));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return bytes;
}

function dependencyEdges(rows: Record<string, ResolvedDependency>) {
  const edges = new Map<string, string[]>();
  for (const [name, { required_by }] of Object.entries(rows)) {
    for (const { by } of required_by) {
      const dependencies = edges.get(by) ?? [];
      dependencies.push(name);
      edges.set(by, dependencies);
    }
  }
  return edges;
}

export async function resolveLevel({
  fetcher,
  budget,
  baseline,
  held,
  focus,
}: {
  fetcher: PackageFetcher;
  budget: FetchBudget;
  baseline: (record: ImportRecord) => Promise<Files | undefined>;
  held: ReadonlyMap<string, LevelImport>;
  focus: SelectedRoot;
}): Promise<LevelResolution> {
  const { record } = focus;
  const dependency = !chosenImport(record);
  const updating = dependency || Boolean(held.get(record.name)?.record);
  const own = (taken: ImportTaken, files = focus.files): Resolved => ({
    record: { ...record, taken },
    files,
    title: record.name,
  });
  const fallback = (unresolved?: string): LevelResolution =>
    dependency
      ? failImport(
          "dependency_unresolved",
          unresolved ?? "No chosen import reaches this dependency.",
        )
      : { ok: true, packages: [own({ ...record.taken, unresolved })] };

  const refresh = updating
    ? reachableDependencies(record.name, (name) =>
        Object.keys(
          dependenciesOf(name === record.name ? focus.files : (held.get(name)?.files ?? {})),
        ),
      )
    : new Set<string>();
  if (dependency) refresh.add(record.name);
  if (
    !record.plugin &&
    !dependency &&
    Object.keys(dependenciesOf(focus.files)).length === 0 &&
    held.size === 0
  )
    return fallback();

  const locked = new Map<string, LockedDependency>();
  const retained = new Map<string, SelectedRoot>();
  const localTrees = new Map<string, () => Promise<Files | undefined>>();
  const listingRepos = new Map<string, string>();

  // Mars's network resolver requires URL-shaped roots. Uploaded roots answer
  // only from this request or a retained baseline; their synthetic identity is
  // never fetched or written as upstream provenance.
  const uploadUrl = (record: ImportRecord) =>
    record.upload && `github.com/flow-local/${record.upload.digest}`;
  const uploadCommit = (record: ImportRecord) => record.taken.commit.slice(0, 40);
  const uploads = new Map<string, ImportRecord>();
  function addLock(entry: ImportRecord, files: () => Promise<Files | undefined>) {
    const { taken, plugin } = entry;
    const { url, version, subpath, commit, content } = taken;
    const uploaded = uploadUrl(entry);
    if (uploaded) {
      const commit = uploadCommit(entry);
      uploads.set(githubUrl(uploaded), entry);
      locked.set(entry.name, { url: uploaded, commit });
      localTrees.set(treeKey(uploaded, commit, null), files);
      return;
    }
    if (!url) return;
    locked.set(entry.name, { url, version, subpath, commit, plugin, content });
    if (plugin) listingRepos.set(githubUrl(url), entry.name);
    if (plugin && !content) return;
    const tree = content ?? { url, commit, subpath };
    localTrees.set(treeKey(tree.url, tree.commit, tree.subpath ?? null), files);
  }
  for (const entry of held.values()) {
    if (!entry.record || entry.name === record.name) continue;
    const prior = entry.record;
    addLock(prior, () => baseline(prior));
    const root = { record: prior, files: entry.files };
    if (chosenImport(prior)) retained.set(entry.name, root);
  }
  addLock(record, dependency ? () => baseline(record) : async () => focus.files);
  const answers = new Map<string, Answer>();
  const trees = new Map<string, FetchedTree>();
  const releases = new Map<string, ReturnType<typeof latestRelease>>();
  const releaseFor = (url: string) => {
    const repo = githubUrl(url);
    const existing = releases.get(repo);
    if (existing) return existing;
    const found = latestRelease(fetcher, repo, budget);
    releases.set(repo, found);
    return found;
  };
  const answer = async (need: Need): Promise<Answer> => {
    try {
      const localRoot = uploads.get(githubUrl(need.url));
      if (localRoot) {
        const commit = uploadCommit(localRoot);
        if (need.kind === "tags") return { need, tags: [] };
        if (need.kind === "ref") return { need, commit };
        if (need.commit !== commit || need.path) return { need, missing: true };
      }
      if (need.kind === "tags") {
        const release = await releaseFor(need.url);
        return { need, tags: release ? [release] : [] };
      }
      if (need.kind === "ref") {
        const release = await releaseFor(need.url);
        return {
          need,
          commit: release?.commit ?? (await fetcher.resolveRef(need.url, "HEAD", budget)),
        };
      }
      const at = treeKey(need.url, need.commit, need.path);
      // A listing and a root plugin can share a tree key. Answer with the listing
      // when Mars may need to locate a refreshed or previously unrecorded plugin.
      const listing = listingRepos.get(githubUrl(need.url));
      const local =
        need.path === null && listing && refresh.has(listing) ? undefined : localTrees.get(at);
      const baseline = local && (await local());
      if (local && baseline === undefined)
        return { need, failed: "The kept baseline for this package is missing" };
      // A held package's manifest answers graph questions; item selection is separate.
      const files = baseline
        ? Object.fromEntries(
            Object.entries(
              baseline[MANIFEST_PATH] === undefined
                ? baseline
                : {
                    [MANIFEST_PATH]: baseline[MANIFEST_PATH],
                  },
            ).map(([path, text]) => [path, encoder.encode(text)]),
          )
        : (await fetchAt(need)).files;
      return {
        url: need.url,
        commit: need.commit,
        path: need.path,
        files: Object.fromEntries(
          Object.entries(files).map(([path, bytes]) => [
            need.path ? `${need.path}/${path}` : path,
            graphFile(path, bytes),
          ]),
        ),
      };
    } catch (error) {
      if (error instanceof PackageFetchError && error.code === "not-found")
        return { need, missing: true };
      if (error instanceof PackageFetchError || error instanceof FetchBudgetError)
        return { need, failed: error.message };
      throw error;
    }
  };

  async function fetchAt({ url, commit, path }: TreeNeed, version?: string | null) {
    const at = treeKey(url, commit, path);
    const existing = trees.get(at);
    if (existing) return existing;
    const fetch = (sha: string) =>
      fetcher.fetchTree(
        { url, revision: { commit: sha, version: version ?? undefined, path: path ?? "" } },
        budget,
      );
    let tree: FetchedTree;
    try {
      tree = await fetch(commit);
    } catch (error) {
      if (!(error instanceof PackageFetchError) || error.code !== "not-found") throw error;
      const peeled = await fetcher.resolveRef(url, commit, budget);
      if (peeled === commit) throw error;
      tree = await fetch(peeled);
    }
    trees.set(at, tree);
    return tree;
  }

  const rootEntry = ({ record, files }: SelectedRoot): DependencyEntry => ({
    url: record.url ?? uploadUrl(record),
    subpath: record.subpath,
    dialect: record.dialect,
    plugin: record.upload ? undefined : record.plugin,
    ...(record.items !== undefined && {
      agents: Object.keys(files).flatMap((path) => agentSlugOf(path) ?? []),
      skills: Object.keys(files).flatMap((path) => skillSlugOf(path) ?? []),
    }),
  });
  const manifestFor = (roots: readonly SelectedRoot[]) =>
    stringify({
      package: { name: "flow-level", version: "0.0.0", schema: 1 },
      dependencies: Object.fromEntries(roots.map((root) => [root.record.name, rootEntry(root)])),
    });
  async function resolve(manifest: string) {
    for (;;) {
      const result = resolveGraph({
        root: { manifest },
        locked: Object.fromEntries(locked),
        refresh: [...refresh],
        answers: [...answers.values()],
      });
      if ("failed" in result) return { unresolved: result.failed.message };
      if ("resolved" in result) {
        if (
          !dependency &&
          result.resolved.lock[record.name]?.commit !==
            (record.upload ? uploadCommit(record) : record.taken.commit)
        )
          return {
            unresolved: `The level's dependencies require a different version of "${record.name}" than the one reviewed.`,
          };
        if (updating) {
          const edges = dependencyEdges(result.resolved.dependencies);
          const fresh = [
            ...reachableDependencies(record.name, (name) => edges.get(name) ?? []),
          ].filter(
            (name) => !refresh.has(name) && locked.has(name) && !held.get(name)?.record?.upload,
          );
          if (fresh.length) {
            for (const name of fresh) refresh.add(name);
            answers.clear(); // A retained plugin tree may now need its marketplace listing.
            continue;
          }
        }
        return { resolved: result.resolved };
      }
      const batch = await Promise.all(
        result.needs.map(async (need) => {
          const key = JSON.stringify(need);
          return [key, answers.get(key) ?? (await answer(need))] as const;
        }),
      );
      for (const [key, provided] of batch) answers.set(key, provided);
    }
  }

  async function materialize(
    roots: readonly SelectedRoot[],
    resolved: {
      dependencies: Record<string, ResolvedDependency>;
      lock: Record<string, LockedDependency>;
    },
    conflict?: string,
  ): Promise<LevelResolution> {
    const rows = Object.entries(resolved.dependencies);
    const edges = dependencyEdges(resolved.dependencies);
    const requested = reachableDependencies(record.name, (name) => edges.get(name) ?? []);
    for (const [name, row] of rows) {
      if (name === record.name) continue;
      const prior = held.get(name)?.record;
      if (prior?.upload && uploadUrl(prior) === row.url) continue;
      if (prior && (!updating || conflict) && !sameTree(prior.taken, row)) {
        // A single-root resolve hasn't checked whether the other requesters accept a move.
        return fallback(
          conflict ??
            `Dependency "${name}" needs a different version than the one already imported.`,
        );
      }
    }
    const sources = await Promise.all(
      rows.map(async ([name, row]) => {
        const isFocus = name === record.name;
        if (isFocus && !dependency) return { name, files: focus.files };
        const uploaded = uploads.get(githubUrl(row.url));
        if (uploaded) return { name, files: held.get(name)?.files ?? {} };
        const prior = held.get(name);
        const lock = resolved.lock[name];
        if (prior && !prior.record) return { name, files: prior.files };
        const current = prior?.record;
        const unchanged = current && sameTree(current.taken, row);
        if (current && unchanged && !isFocus && !requested.has(name))
          return { name, files: (await baseline(current)) ?? prior.files };
        const chosen = isFocus ? record : current;
        // The kept content answers the graph. Translating a selected marketplace
        // plugin still needs its listing, which carries the component selection.
        const plugin = chosen?.url && chosen.plugin;
        const from = plugin ? row : (row.content ?? row);
        const tree = await fetchAt(
          { kind: "tree", url: githubUrl(from.url), commit: from.commit, path: from.subpath },
          row.version,
        );
        const source = importSource(tree, {
          url: githubUrl(from.url),
          hint: chosen?.dialect ? { dialect: chosen.dialect } : plugin ? { plugin } : undefined,
        });
        return {
          name,
          files: source.build(chosen?.items).files,
          source,
          row: lock,
          commit: row.commit,
        };
      }),
    );
    const packages = new Map(
      sources.map(({ name, files }) => [name, { prepared: readPackage(files) }]),
    );
    const selected = new Map<string, Set<string>>();
    for (const { record } of roots) {
      const root = packages.get(record.name);
      if (!root) continue;
      const { items } = selectItems({ root, packages });
      for (const { package: name, kind, slug } of items) {
        if (name === null) continue;
        const keys = selected.get(name) ?? new Set<string>();
        keys.add(`${kind}/${slug}`);
        selected.set(name, keys);
      }
    }
    const root = resolved.lock[record.name];
    let focusPackage: Resolved;
    if (dependency) {
      const source = sources.find(({ name }) => name === record.name);
      if (!source?.source || !source.commit) return fallback(conflict);
      focusPackage = own(takenFrom(root, source.commit), selectedFiles(source.source, record.name));
    } else {
      const taken =
        root && !record.upload
          ? takenFrom(root, record.taken.commit)
          : { ...record.taken, unresolved: undefined };
      focusPackage = own(taken);
    }
    return {
      ok: true,
      packages: [
        focusPackage,
        ...sources.flatMap(({ name, files, source, row, commit }) => {
          if (name === record.name || !source || !row || !commit) return [];
          const prior = held.get(name)?.record;
          return [
            {
              record: {
                ...prior,
                name,
                plugin: prior?.plugin ?? row.plugin,
                taken: takenFrom(row, commit, prior?.taken.unresolved),
              },
              title: source.name,
              files: chosenImport(prior) ? files : selectedFiles(source, name),
            },
          ];
        }),
      ],
      reachable: new Set(rows.map(([name]) => name)),
    };

    function selectedFiles(source: ReturnType<typeof importSource>, name: string) {
      const paths = source.items.flatMap(({ kind, name: slug, sourcePath }) =>
        selected.get(name)?.has(`${kind}/${slug}`) ? [sourcePath] : [],
      );
      return source.build(paths).files;
    }
  }

  const chosenRoots = [...retained.values()];
  if (chosenImport(record)) chosenRoots.push(focus);
  let roots = chosenRoots;
  let result = await resolve(manifestFor(roots));
  let conflict: string | undefined;
  if (result.unresolved && chosenImport(record) && retained.size) {
    conflict = result.unresolved;
    roots = [focus];
    result = await resolve(manifestFor(roots));
  }
  if (!result.resolved) return fallback(result.unresolved);
  try {
    return await materialize(roots, result.resolved, conflict);
  } catch (error) {
    if (error instanceof PackageFetchError || error instanceof FetchBudgetError)
      return fallback(error.message);
    throw error;
  }
}
