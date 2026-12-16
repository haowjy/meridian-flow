import type { FetchBudget, FetchedTree, PackageFetcher } from "../../ports/package-fetcher.js";
import { folderOf } from "../package-levels.js";
import type { BaselineLoader } from "./import-baseline.js";
import { IMPORT_TRANSLATOR } from "./import-files.js";
import type { ImportRecord } from "./import-record.js";
import type { importSource } from "./import-source.js";
import { destination, type LevelImport } from "./level-imports.js";
import { planPackageVersion } from "./plan-package-version.js";
import { resolveLevel, type SelectedRoot } from "./resolve-level.js";
import type { ImportLevel } from "./write-import-level.js";

function extendSelection(prior: ImportRecord | undefined, request?: readonly string[]) {
  if (request === undefined || ((prior?.url || prior?.upload) && prior.items === undefined))
    return undefined;
  return [...new Set([...(prior?.items ?? []), ...request])].sort();
}

export function importSelection(
  tree: FetchedTree,
  source: ReturnType<typeof importSource>,
  held: ImportLevel["held"],
  {
    selection,
    upload,
    current,
  }: { selection?: readonly string[]; upload?: string; current?: ImportRecord },
) {
  const prior = current ?? held.get(source.name)?.record;
  const items = extendSelection(prior, selection);
  const built = source.build(items);
  const record: ImportRecord = {
    name: current?.name ?? source.name,
    url: source.upstream ? `https://${source.upstream}` : undefined,
    upload: upload
      ? prior?.upload?.digest === tree.commit
        ? prior.upload
        : { name: upload, digest: tree.commit, importedAt: new Date().toISOString() }
      : undefined,
    subpath: source.plugin ? undefined : source.subpath,
    plugin: source.plugin?.name,
    dialect: source.plugin ? undefined : source.dialect,
    items,
    taken: {
      url: source.upstream,
      version: tree.version,
      commit: tree.commit,
      subpath: source.subpath,
      content: source.plugin?.content,
      translator: IMPORT_TRANSLATOR,
    },
  };
  return { focus: { record, files: built.files }, dropped: built.dropped };
}

export async function planImport(
  fetcher: PackageFetcher,
  budget: FetchBudget,
  { held, occupied }: ImportLevel,
  focus: SelectedRoot,
  loadBaseline: BaselineLoader,
  target?: LevelImport,
) {
  const used = new Set(occupied);
  const resolved = await resolveLevel({
    fetcher,
    budget,
    baseline: ({ taken }) => loadBaseline(taken.baseline),
    held,
    focus,
  });
  if (!resolved.ok) return resolved;
  const plans = await Promise.all(
    resolved.packages.map(async ({ record, files, title }, index) => {
      const prior = (index === 0 ? target : undefined) ?? held.get(record.name);
      const folderName = prior?.record ? prior.folderName : destination(used, record.name);
      const baseline = await loadBaseline(prior?.record?.taken.baseline);
      return {
        ...planPackageVersion({
          prior: prior?.record ? prior : undefined,
          record,
          baseline: prior?.record ? (baseline ?? null) : {},
          upstream: files,
          folder: folderOf(folderName),
        }),
        folderName,
        title,
      };
    }),
  );
  return { ok: true as const, plans, reachable: resolved.reachable };
}
