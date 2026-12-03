import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { folderOf } from "../package-levels.js";
import type { baselineReader } from "./import-baseline.js";
import { IMPORT_RECORD_PATH, type ImportPrevious, type ImportRecord } from "./import-record.js";
import type { LevelImport } from "./level-imports.js";
import { fileAt } from "./plan-update.js";

type WithPrevious = ImportRecord & { previous: ImportPrevious };

export function hasPrevious(record: ImportRecord | undefined): record is WithPrevious {
  return record?.previous !== undefined;
}

export function updateHistory(
  { held, occupied }: { held: ReadonlyMap<string, LevelImport>; occupied: ReadonlySet<string> },
  load: ReturnType<typeof baselineReader>,
) {
  const groups = new Map<string, Set<string>>();
  const reads = new Map<string, ReturnType<typeof read>>();
  for (const [name, entry] of held) {
    const update = entry.record?.previous?.update;
    if (!update) continue;
    const members = groups.get(update) ?? new Set();
    members.add(name);
    groups.set(update, members);
  }
  async function read(previous: ImportPrevious) {
    const group = groups.get(previous.update);
    if (
      !group ||
      group.size !== previous.members.length ||
      previous.members.some((name) => !group.has(name))
    )
      return { status: "incomplete" } as const;

    for (const name of group) {
      const removed = held.get(name)?.record?.previous?.removed ?? [];
      if (
        removed.some(
          ({ folder, record }) =>
            occupied.has(folderOf(folder) + IMPORT_RECORD_PATH) || held.get(record.name)?.record,
        )
      )
        return { status: "incomplete" } as const;
    }

    const members = await Promise.all(
      [...group].map(async (name) => {
        const entry = held.get(name);
        if (!entry || !hasPrevious(entry.record)) return;
        const record = entry.record;
        const { previous } = record;
        const [oldBaseline, newBaseline, removed] = await Promise.all([
          "added" in previous ? {} : load(previous.baseline),
          load(record.taken.baseline),
          Promise.all(
            (previous.removed ?? []).map(async (item) => ({
              ...item,
              baseline: item.deleted.length ? await load(item.record.taken.baseline) : {},
            })),
          ),
        ]);
        const contains = (files: Record<string, string>, paths: string[]) =>
          paths.every((path) => path !== IMPORT_RECORD_PATH && fileAt(files, path) !== undefined);
        if (
          !oldBaseline ||
          !newBaseline ||
          !contains(oldBaseline, [...previous.replaced, ...previous.deleted]) ||
          !contains(newBaseline, [...previous.replaced, ...previous.created]) ||
          removed.some(
            ({ baseline, deleted, folder }) =>
              !baseline ||
              !contains(baseline, deleted) ||
              folder === "." ||
              folder === ".." ||
              normalEntryName("folder", folder) !== folder,
          )
        )
          return;
        return { entry, record, oldBaseline, newBaseline, removed };
      }),
    );
    if (members.some((member) => member === undefined))
      return { status: "baseline_unavailable" } as const;
    return { status: "ready", members: members.filter((member) => member !== undefined) } as const;
  }

  return (previous: ImportPrevious) => {
    const cached = reads.get(previous.update);
    if (cached) return cached;
    const result = read(previous);
    reads.set(previous.update, result);
    return result;
  };
}
