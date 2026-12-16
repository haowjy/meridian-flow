import type { ApplyFilesInput, FileChanges } from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import { sourceDigest } from "../compile-package.js";
import { PACKAGES_DIR } from "../level-packages.js";
import { MANIFEST_PATH } from "../mars.js";
import { folderOf } from "../package-levels.js";
import type { createPackageSaver } from "../save-packages.js";
import { type BaselineLoader, UPSTREAM_COORDINATE } from "./import-baseline.js";
import {
  chosenImport,
  IMPORT_RECORD_PATH,
  type ImportRecord,
  writeImportRecord,
} from "./import-record.js";
import { dependenciesOf, reachableDependencies, requiredByImports } from "./level-imports.js";
import { planUpdate } from "./plan-update.js";
import type { ImportLevel, ImportScope } from "./write-import-level.js";

type Files = Record<string, string>;

export function planPackageVersion({
  prior,
  record,
  baseline,
  upstream,
  folder,
}: {
  prior?: { files: Files; record?: ImportRecord; text?: string };
  record: ImportRecord;
  baseline: Files | null;
  upstream: Files;
  folder: string;
}) {
  const edits = planUpdate({ baseline, upstream, live: prior?.files ?? {} });
  const files: ApplyFilesInput["files"] = Object.fromEntries(
    Object.entries(edits.applyFiles).map(([path, edit]) => [folder + path, edit]),
  );
  const target = writeImportRecord({
    ...record,
    taken: {
      ...record.taken,
      baseline: sourceDigest({ coordinate: UPSTREAM_COORDINATE, files: upstream }),
    },
  });
  const previous = prior?.record && writeImportRecord(prior.record);
  if (previous !== target) files[folder + IMPORT_RECORD_PATH] = { base: prior?.text, target };
  return { files, edits, record, upstream, folder, newFolder: !prior };
}

function actualPaths(result: FileChanges, folder: string, planned: ReturnType<typeof planUpdate>) {
  const was = (path: string, outcome: string) => result[folder + path]?.outcome === outcome;
  return {
    replaced: planned.replaced.filter((path) => was(path, "merged")),
    created: planned.created.filter((path) => was(path, "created")),
    deleted: planned.deleted.filter((path) => was(path, "deleted")),
  };
}

export async function planVersionWrites(
  here: ImportLevel,
  plans: readonly ReturnType<typeof planPackageVersion>[],
  load: BaselineLoader,
  resultReachable?: ReadonlySet<string>,
) {
  const released = new Set<string>();
  if (resultReachable) {
    const before = new Map(
      [...here.held].map(([name, { files }]) => [name, Object.keys(dependenciesOf(files))]),
    );
    const after = new Map(before);
    const imports = new Map<string, { record?: ImportRecord }>(here.held);
    for (const { record, edits } of plans) {
      imports.set(record.name, { record });
      for (const dependency of reachableDependencies(record.name, (name) => before.get(name) ?? []))
        released.add(dependency);
      const manifest = edits.applyFiles[MANIFEST_PATH];
      if (manifest)
        after.set(
          record.name,
          manifest.target === undefined
            ? []
            : Object.keys(dependenciesOf({ [MANIFEST_PATH]: manifest.target })),
        );
    }
    const requiredBy = requiredByImports(imports, (name) => after.get(name) ?? []);
    for (const name of released) {
      if (
        requiredBy.has(name) ||
        resultReachable.has(name) ||
        chosenImport(imports.get(name)?.record)
      )
        released.delete(name);
    }
  }
  const removals = await Promise.all(
    [...released].flatMap((name) => {
      const entry = here.held.get(name);
      const record = entry?.record;
      if (!entry || !record) return [];
      return [
        load(record.taken.baseline).then((baseline) => ({
          folder: folderOf(entry.folderName),
          folderName: entry.folderName,
          base: entry.text,
          edits: planUpdate({
            baseline: baseline ?? null,
            upstream: {},
            live: entry.files,
          }),
        })),
      ];
    }),
  );
  const files: ApplyFilesInput["files"] = {};
  for (const change of plans) Object.assign(files, change.files);
  for (const { folder, edits, base } of removals) {
    for (const [path, edit] of Object.entries(edits.applyFiles)) files[folder + path] = edit;
    files[folder + IMPORT_RECORD_PATH] = { base };
  }
  const changes = [...plans, ...removals].filter(({ folder }) =>
    Object.keys(files).some((path) => path.startsWith(folder)),
  );
  return {
    files,
    pruneFolders: removals.map(({ folderName }) => `${PACKAGES_DIR}${folderName}`),
    recheck: (current: ImportLevel) =>
      plans.every(
        ({ folder, newFolder }) => !newFolder || !current.occupied.has(folder.slice(0, -1)),
      ),
    publish(
      settle: ReturnType<typeof createPackageSaver>["settlePackages"],
      { userId, level, projectId }: ImportScope,
      result: FileChanges,
    ) {
      const packages = changes.flatMap(({ folder }) => {
        const paths = Object.entries(files).flatMap(([path, edit]) => {
          if (!path.startsWith(folder)) return [];
          const actual = result[path];
          return actual &&
            (actual.outcome === "created" ||
              actual.outcome === "deleted" ||
              (actual.outcome === "merged" && actual.text === edit.target))
            ? [path]
            : [];
        });
        return paths.length ? [{ level, folder, paths }] : [];
      });
      return packages.length ? settle(userId, { projectId, packages }) : [];
    },
    async finish(store: AgentRevisionStore, result: FileChanges) {
      await Promise.all(
        plans
          .filter(({ files }) => Object.keys(files).length)
          .map(({ upstream }) => store.keepSource(UPSTREAM_COORDINATE, upstream)),
      );
      return changes.map(({ folder, edits, ...entry }) => {
        const change: "added" | "updated" | "removed" =
          "newFolder" in entry ? (entry.newFolder ? "added" : "updated") : "removed";
        const { applyFiles: _, ...lists } = edits;
        return {
          folder,
          change,
          ...lists,
          ...actualPaths(result, folder, edits),
          skipped: Object.keys(edits.applyFiles).filter((path) => {
            const outcome = result[folder + path]?.outcome;
            return outcome === "skipped" || outcome === "kept";
          }),
        };
      });
    },
  };
}
