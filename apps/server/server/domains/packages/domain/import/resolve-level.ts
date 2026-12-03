import { stringify } from "smol-toml";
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
  MARS_VERSION,
  type Need,
  type ResolvedDependency,
  readPackage,
  resolveGraph,
  selectItems,
  skillSlugOf,
} from "../mars.js";
import type { ImportRecord } from "./import-record.js";
import { importSource } from "./import-source.js";
import { dependenciesOf, type LevelImport, reachableDependencies } from "./level-imports.js";

type Files = Record<string, string>;
type Resolved = {
  name: string;
  row: LockedDependency;
  commit: string;
  files: Files;
  title: string;
};

type SelectedRoot = { record: ImportRecord; files: Files };
type TreeNeed = Extract<Need, { kind: "tree" }>;
type LevelResolution = {
  dependencies: Resolved[];
  root?: LockedDependency;
  upstream?: Resolved;
  reachable?: Set<string>;
  unresolved?: string;
};

const githubUrl = (url: string) => (url.startsWith("https://") ? url : `https://${url}`);
const treeKey = (url: string, commit: string, path: string | null) =>
  JSON.stringify([githubUrl(url), commit, path || null]);

export async function resolveLevel({
  fetcher,
  budget,
  baseline,
  held,
  focus,
  refresh,
}: {
  fetcher: PackageFetcher;
  budget: FetchBudget;
  baseline: (record: ImportRecord) => Promise<Files | undefined>;
  held: ReadonlyMap<string, LevelImport>;
  focus: SelectedRoot;
  refresh?: string[];
}): Promise<LevelResolution> {
  const { record } = focus;
  if (
    record.plugin ||
    (!refresh && Object.keys(dependenciesOf(focus.files)).length === 0 && held.size === 0)
  )
    return { dependencies: [] };

  const locked = new Map<string, LockedDependency>();
  const retained = new Map<string, SelectedRoot>();
  const localTrees = new Map<string, () => Promise<Files | undefined>>();
  const encoder = new TextEncoder();

  function addLock(entry: ImportRecord, files: () => Promise<Files | undefined>) {
    const { url, version, subpath, commit } = entry.taken;
    if (!url || entry.plugin) return;
    locked.set(entry.name, { url, version, subpath, commit });
    localTrees.set(treeKey(url, commit, subpath ?? null), files);
  }
  for (const entry of held.values()) {
    if (!entry.record || entry.name === record.name) continue;
    const prior = entry.record;
    addLock(prior, () => baseline(prior));
    if (prior.url && !prior.plugin) retained.set(entry.name, { record: prior, files: entry.files });
  }
  addLock(record, refresh ? () => baseline(record) : async () => focus.files);
  const focusKey = treeKey(
    record.taken.url ?? "",
    record.taken.commit,
    record.taken.subpath ?? null,
  );

  const answers = new Map<string, Answer>();
  const trees = new Map<string, FetchedTree>();
  const answer = async (need: Need): Promise<Answer> => {
    try {
      if (need.kind === "tags") return { need, tags: await fetcher.listTags(need.url, budget) };
      if (need.kind === "ref")
        return { need, commit: await fetcher.resolveRef(need.url, need.ref, budget) };
      const at = treeKey(need.url, need.commit, need.path);
      const local = localTrees.get(at);
      const baseline = local && (await local());
      if (local && baseline === undefined && !(refresh && at === focusKey))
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
            bytes,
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

  async function fetchAt({ url, commit, path }: TreeNeed, ref: string | null = null) {
    const at = treeKey(url, commit, path);
    const existing = trees.get(at);
    if (existing) return existing;
    const fetch = (sha: string) =>
      fetcher.fetchTree({ url, pin: { commit: sha, ref, path: path ?? "" } }, budget);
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
    url: record.url,
    subpath: record.subpath,
    version: record.version,
    dialect: record.dialect,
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
        refresh,
        answers: [...answers.values()],
      });
      if ("failed" in result) return { unresolved: result.failed.message };
      if ("resolved" in result) {
        if (!refresh && result.resolved.lock[record.name]?.commit !== record.taken.commit)
          return {
            unresolved: `The level's dependencies require a different version of "${record.name}" than the one reviewed.`,
          };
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
    const edges = new Map<string, string[]>();
    const rows = Object.entries(resolved.dependencies);
    for (const [name, { required_by }] of rows) {
      for (const { by } of required_by) {
        const dependencies = edges.get(by) ?? [];
        dependencies.push(name);
        edges.set(by, dependencies);
      }
    }
    const requested = reachableDependencies(record.name, (name) => edges.get(name) ?? []);
    for (const [name, row] of rows) {
      if (name === record.name) continue;
      const prior = held.get(name)?.record;
      if (
        prior &&
        (!refresh || conflict) &&
        treeKey(prior.taken.url ?? "", prior.taken.commit, prior.taken.subpath ?? null) !==
          treeKey(row.url, row.commit, row.subpath)
      ) {
        // A single-root resolve hasn't checked whether the other requesters accept a move.
        return {
          dependencies: [],
          unresolved:
            conflict ??
            `Dependency "${name}" needs a different version than the one already imported.`,
        };
      }
    }
    const sources = await Promise.all(
      rows.map(async ([name, row]) => {
        const isFocus = name === record.name;
        if (isFocus && !refresh) return { name, files: focus.files };
        const prior = held.get(name);
        const lock = resolved.lock[name];
        if (prior && !prior.record) return { name, files: prior.files };
        const current = prior?.record;
        const sameTree =
          current &&
          treeKey(current.taken.url ?? "", current.taken.commit, current.taken.subpath ?? null) ===
            treeKey(row.url, row.commit, row.subpath);
        if (current && sameTree && !isFocus && !requested.has(name))
          return { name, files: (await baseline(current)) ?? prior.files };
        const chosen = isFocus ? record : current;
        if (isFocus && chosen?.url && sameTree && chosen.taken.translator === MARS_VERSION) {
          const files = await baseline(chosen);
          if (files) return { name, files, row: lock, commit: row.commit };
        }

        const from = row.content ?? row;
        const tree = await fetchAt(
          { kind: "tree", url: githubUrl(from.url), commit: from.commit, path: from.subpath },
          row.version,
        );
        const source = importSource(tree, {
          url: githubUrl(from.url),
          hint: chosen?.dialect
            ? { dialect: chosen.dialect }
            : lock.plugin && !row.content
              ? { plugin: lock.plugin }
              : undefined,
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
    const own = sources.find(({ name }) => name === record.name);
    return {
      root: resolved.lock[record.name],
      upstream:
        own?.row && own.commit
          ? {
              name: record.name,
              row: own.row,
              commit: own.commit,
              title: record.name,
              files:
                record.url || own.source === undefined
                  ? own.files
                  : selectedFiles(own.source, record.name),
            }
          : undefined,
      reachable: new Set(rows.map(([name]) => name)),
      dependencies: sources.flatMap(({ name, files, source, row, commit }) => {
        if (name === record.name || !source || !row || !commit) return [];
        return [
          {
            name,
            row,
            commit,
            title: source.name,
            files: held.get(name)?.record?.url ? files : selectedFiles(source, name),
          },
        ];
      }),
    };

    function selectedFiles(source: ReturnType<typeof importSource>, name: string) {
      const paths = source.items.flatMap(({ kind, name: slug, sourcePath }) =>
        selected.get(name)?.has(`${kind}/${slug}`) ? [sourcePath] : [],
      );
      return source.build(paths).files;
    }
  }

  const chosenRoots = [...retained.values()];
  if (record.url) chosenRoots.push(focus);
  let roots = chosenRoots;
  let result = await resolve(manifestFor(roots));
  let conflict: string | undefined;
  if (result.unresolved && record.url && retained.size) {
    conflict = result.unresolved;
    roots = [focus];
    result = await resolve(manifestFor(roots));
  }
  if (!result.resolved) return { dependencies: [], unresolved: result.unresolved };
  try {
    return await materialize(roots, result.resolved, conflict);
  } catch (error) {
    if (error instanceof PackageFetchError || error instanceof FetchBudgetError)
      return { dependencies: [], unresolved: error.message };
    throw error;
  }
}
