import {
  type AgentsLevel,
  agentPackageFolder,
  agentPackageName,
  agentPackageOf,
} from "@meridian/contracts/agents";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import type { LevelFiles } from "../../ports/agent-level-files.js";
import { splitLevel } from "../level-packages.js";
import { MANIFEST_PATH, readManifest } from "../mars.js";
import {
  chosenImport,
  IMPORT_RECORD_PATH,
  type ImportRecord,
  readPackageImport,
} from "./import-record.js";

export function levelImports(level: AgentsLevel, live: LevelFiles) {
  const split = splitLevel(level, live);
  const entries = split.imports.map(({ folder, source }) =>
    importEntry(folder, source.files, readPackageImport(source.files).record),
  );
  const occupied = new Set([
    ...live.directories,
    ...Object.keys(live.files),
    ...Object.keys(live.problems),
  ]);
  return {
    split,
    occupied,
    held: importsByName(entries, live.directories),
    byFolder: new Map(entries.map((entry) => [entry.folder, entry])),
  };
}

function importEntry(folder: string, files: Record<string, string>, record?: ImportRecord) {
  return {
    name: record?.name ?? agentPackageName(folder),
    folder,
    record,
    text: files[IMPORT_RECORD_PATH],
    files,
  };
}

export type LevelImport = ReturnType<typeof importEntry>;

function importsByName(entries: LevelImport[], directories: readonly string[]) {
  const result = new Map<string, LevelImport>();
  for (const entry of entries) {
    const previous = result.get(entry.name);
    if (!previous || (!previous.record && entry.record)) result.set(entry.name, entry);
  }
  const occupied = new Set(entries.map(({ folder }) => folder));
  for (const path of directories) {
    const pkg = agentPackageOf(path);
    if (pkg?.file !== "" || occupied.has(pkg.folder)) continue;
    const name = agentPackageName(pkg.folder);
    if (!result.has(name)) result.set(name, importEntry(pkg.folder, {}));
  }
  return result;
}

export const dependenciesOf = (files: Record<string, string>) =>
  files[MANIFEST_PATH] === undefined ? {} : (readManifest(files[MANIFEST_PATH]).dependencies ?? {});

export function reachableDependencies(
  name: string,
  dependencies: (name: string) => Iterable<string>,
): Set<string> {
  const visited = new Set([name]);
  for (const current of visited) {
    for (const dependency of dependencies(current)) visited.add(dependency);
  }
  visited.delete(name);
  return visited;
}

export function requiredByImports(
  imports: ReadonlyMap<string, { record?: ImportRecord }>,
  dependencies: (name: string) => Iterable<string>,
) {
  const requiredBy = new Map<string, string[]>();
  for (const [name, { record }] of imports) {
    if (!chosenImport(record)) continue;
    for (const dep of reachableDependencies(name, dependencies)) {
      const roots = requiredBy.get(dep) ?? [];
      roots.push(name);
      requiredBy.set(dep, roots);
    }
  }
  return requiredBy;
}

export function destination(occupied: Set<string>, label: string) {
  const stem = normalEntryName("folder", label);
  let name = stem;
  for (let n = 2; occupied.has(agentPackageFolder(name).slice(0, -1)); n++) {
    const suffix = ` (${n})`;
    const shortened = stem
      .slice(0, 255 - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    name = shortened + suffix;
  }
  const folder = agentPackageFolder(name);
  occupied.add(folder.slice(0, -1));
  return folder;
}

export function unrequiredImports(
  imports: ReadonlyMap<string, { record?: ImportRecord }>,
  dependencies: (name: string) => Iterable<string>,
  candidates: Iterable<string> = imports.keys(),
): string[] {
  const requiredBy = requiredByImports(imports, dependencies);
  return [...candidates].flatMap((name) => {
    const record = imports.get(name)?.record;
    return record && !chosenImport(record) && !requiredBy.has(name) ? [name] : [];
  });
}
