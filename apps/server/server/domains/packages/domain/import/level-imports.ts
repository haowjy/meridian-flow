import type { AgentsLevel } from "@meridian/contracts/agents";
import type { LevelFiles } from "../../ports/agent-level-files.js";
import { PACKAGES_DIR, splitLevel } from "../level-packages.js";
import { MANIFEST_PATH, readManifest } from "../mars.js";
import { IMPORT_RECORD_PATH, type ImportRecord, readPackageImport } from "./import-record.js";

export function levelImports(level: AgentsLevel, live: LevelFiles) {
  const split = splitLevel(level, live);
  const entries = split.imports.map(({ name, source }) => ({
    name,
    files: source.files,
    record: readPackageImport(source.files).record,
  }));
  const occupied = new Set([
    ...live.directories,
    ...Object.keys(live.files),
    ...Object.keys(live.problems),
  ]);
  return { split, occupied, held: importsByName(entries, live.directories) };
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

function importsByName(
  entries: { name: string; files: Record<string, string>; record?: ImportRecord }[],
  directories: readonly string[],
) {
  const result = new Map<string, LevelImport>();
  for (const { name, files, record } of entries) {
    const entry = importEntry(name, files, record);
    const previous = result.get(entry.name);
    if (!previous || (!previous.record && entry.record)) result.set(entry.name, entry);
  }
  const occupied = new Set(entries.map(({ name }) => name));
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
