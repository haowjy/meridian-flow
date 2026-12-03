import type { ApplyFilesInput } from "../../ports/agent-level-files.js";
import {
  IMPORT_RECORD_PATH,
  type ImportPrevious,
  readPackageImport,
  writeRestoredRecord,
} from "./import-record.js";

type Files = Record<string, string>;
type Edits = ApplyFilesInput["files"];

export const fileAt = (files: Files, path: string) =>
  Object.hasOwn(files, path) ? files[path] : undefined;

export function planUpdate({
  baseline,
  upstream,
  live,
}: {
  baseline: Files | null;
  upstream: Files;
  live: Files;
}) {
  const applyFiles: Edits = Object.create(null);
  const plan = {
    applyFiles,
    replaced: [] as string[],
    created: [] as string[],
    deleted: [] as string[],
    keptEdited: [] as string[],
    keptDeleted: [] as string[],
    keptNewCollision: [] as string[],
    keptUpstreamRemoved: [] as string[],
  };
  const paths = new Set([...Object.keys(baseline ?? {}), ...Object.keys(upstream)]);
  for (const path of [...paths].sort()) {
    if (path === IMPORT_RECORD_PATH) continue;
    const old = baseline === null ? undefined : fileAt(baseline, path);
    const next = fileAt(upstream, path);
    const text = fileAt(live, path);
    if (baseline === null) {
      if (text === undefined && next !== undefined) {
        applyFiles[path] = { target: next };
        plan.created.push(path);
      } else if (text !== next) {
        plan.keptEdited.push(path);
      }
    } else if (old !== next) {
      if (old === undefined) {
        if (text !== undefined) plan.keptNewCollision.push(path);
        else {
          applyFiles[path] = { target: next };
          plan.created.push(path);
        }
      } else if (text === undefined) {
        if (next !== undefined) plan.keptDeleted.push(path);
      } else if (text !== old) {
        (next === undefined ? plan.keptUpstreamRemoved : plan.keptEdited).push(path);
      } else {
        applyFiles[path] = { base: old, target: next };
        (next === undefined ? plan.deleted : plan.replaced).push(path);
      }
    }
  }
  return plan;
}

export function planUndoUpdate({
  previous,
  oldBaseline,
  newBaseline,
  live,
}: {
  previous: ImportPrevious;
  oldBaseline: Files;
  newBaseline: Files;
  live: Files;
}) {
  const applyFiles: Edits = Object.create(null);
  for (const path of previous.replaced) {
    applyFiles[path] = { base: fileAt(newBaseline, path), target: fileAt(oldBaseline, path) };
  }
  for (const path of previous.created) applyFiles[path] = { base: fileAt(newBaseline, path) };
  for (const path of previous.deleted) applyFiles[path] = { target: fileAt(oldBaseline, path) };
  const { record } = readPackageImport(live);
  if (record) {
    const { previous: _, ...rest } = record;
    applyFiles[IMPORT_RECORD_PATH] = {
      base: live[IMPORT_RECORD_PATH],
      target: "added" in previous ? undefined : writeRestoredRecord(rest, previous),
    };
  }
  return applyFiles;
}
