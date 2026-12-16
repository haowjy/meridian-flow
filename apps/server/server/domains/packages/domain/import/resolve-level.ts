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
  type Need,
  type ResolvedDependency,
  readPackage,
  resolveGraph,
  selectItems,
  skillSlugOf,
} from "../mars.js";
import { IMPORT_TRANSLATOR } from "./import-files.js";
import { chosenImport, type ImportRecord, type ImportTaken } from "./import-record.js";
import { importSource } from "./import-source.js";
import { dependenciesOf, type LevelImport, reachableDependencies } from "./level-imports.js";

type Files = Record<string, string>;

export function resolvedContent({ content }: LockedDependency): ImportTaken["content"] {
  if (content?.url && content.commit)
    return {
      url: content.url,
      commit: content.commit,
      ...(content.subpath && { subpath: content.subpath }),
    };
}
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
  const updating = Boolean(refresh || held.get(record.name)?.record);
  if (
    !record.plugin &&
    !refresh &&
    Object.keys(dependenciesOf(focus.files)).length === 0 &&
    held.size === 0
  )
    return { dependencies: [] };

  const locked = new Map<string, LockedDependency>();
  const retained = new Map<string, SelectedRoot>();
  const localTrees = new Map<string, () => Promise<Files | undefined>>();
  const encoder = new TextEncoder();
  const listingRepos = new Set<string>();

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
    if (plugin && (!content || refresh?.includes(entry.name))) {
      listingRepos.add(githubUrl(url));
      return;
    }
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
      const localRoot = uploads.get(githubUrl(need.url));
      if (localRoot) {
        const commit = uploadCommit(localRoot);
        if (need.kind === "tags") return { need, tags: [] };
        if (need.kind === "ref") return { need, commit };
        if (need.commit !== commit || need.path) return { need, missing: true };
      }
      if (need.kind === "tags") return { need, tags: await fetcher.listTags(need.url, budget) };
      if (need.kind === "ref")
        return { need, commit: await fetcher.resolveRef(need.url, need.ref, budget) };
      const at = treeKey(need.url, need.commit, need.path);
      // A listing and a root plugin can share a tree key. Answer with the listing
      // when Mars may need to locate a refreshed or previously unrecorded plugin.
      const local =
        need.path === null && listingRepos.has(githubUrl(need.url))
          ? undefined
          : localTrees.get(at);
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
    url: record.url ?? uploadUrl(record),
    subpath: record.subpath,
    version: record.version,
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
        refresh,
        answers: [...answers.values()],
      });
      if ("failed" in result) return { unresolved: result.failed.message };
      if ("resolved" in result) {
        if (
          !refresh &&
          result.resolved.lock[record.name]?.commit !==
            (record.upload ? uploadCommit(record) : record.taken.commit)
        )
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
      if (prior?.upload && uploadUrl(prior) === row.url) continue;
      if (prior && (!updating || conflict) && !sameTree(prior.taken, row)) {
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
        if (isFocus && chosen?.url && unchanged && chosen.taken.translator === IMPORT_TRANSLATOR) {
          const files = await baseline(chosen);
          if (files) return { name, files, row: lock, commit: row.commit };
        }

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
            files: chosenImport(held.get(name)?.record) ? files : selectedFiles(source, name),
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
  if (chosenImport(record)) chosenRoots.push(focus);
  let roots = chosenRoots;
  let result = await resolve(manifestFor(roots));
  let conflict: string | undefined;
  if (result.unresolved && chosenImport(record) && retained.size) {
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
