import type { AgentsLevel } from "@meridian/contracts/agents";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import type { LevelFiles } from "../../ports/agent-level-files.js";
import { PACKAGES_DIR, splitLevel } from "../level-packages.js";
import { MANIFEST_PATH, readManifest } from "../mars.js";
import {
  chosenImport,
  IMPORT_RECORD_PATH,
  type ImportRecord,
  readPackageImport,
} from "./import-record.js";

export function levelImports(level: AgentsLevel, live: LevelFiles) {
  const split = splitLevel(level, live);
  const entries = split.imports.map(({ name, source }) =>
    importEntry(name, source.files, readPackageImport(source.files).record),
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
    byFolder: new Map(entries.map((entry) => [entry.folderName, entry])),
  };
}

function importEntry(folderName: string, files: Record<string, string>, record?: ImportRecord) {
  return {
    name: record?.name ?? folderName,
    folderName,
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
  const occupied = new Set(entries.map(({ folderName }) => folderName));
  for (const path of directories) {
    if (!path.startsWith(PACKAGES_DIR)) continue;
    const name = path.slice(PACKAGES_DIR.length);
    if (name && !name.includes("/") && !result.has(name) && !occupied.has(name))
      result.set(name, importEntry(name, {}));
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
  for (let n = 2; occupied.has(PACKAGES_DIR + name); n++) {
    const suffix = ` (${n})`;
    const shortened = stem
      .slice(0, 255 - suffix.length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
    name = shortened + suffix;
  }
  occupied.add(PACKAGES_DIR + name);
  return name;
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
