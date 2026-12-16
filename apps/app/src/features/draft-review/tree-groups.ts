import { t } from "@lingui/core/macro";
import {
  changedFolders,
  type LandingFault,
  landingFaults,
  ROOT,
  type TreeProjection,
  type TreeRecord,
} from "@meridian/project-tree";

export type FolderChange =
  | { kind: "new" }
  | { kind: "deleted" }
  | { kind: "changed"; was: string | null; moved: { into: string } | "top" | null };

export type ChangeGroup<T> = {
  folder: {
    id: string;
    name: string;
    change: FolderChange;
    fault: LandingFault | null;
    folders: string[];
  } | null;
  files: T[];
  inner: ChangeGroup<T>[];
};

export function groupFiles<T>(group: ChangeGroup<T>): T[] {
  return [...group.files, ...group.inner.flatMap(groupFiles)];
}

export function groupsOf<T>(groups: readonly ChangeGroup<T>[]): ChangeGroup<T>[] {
  return groups.flatMap((group) => [group, ...groupsOf(group.inner)]);
}

export type WorkTreeChanges = {
  work: Pick<TreeProjection, "nodes" | "skipped">;
  live: Pick<TreeProjection, "nodes">;
  pending: readonly TreeRecord[];
  faults: ReadonlyMap<string, LandingFault>;
  folders: ReadonlySet<string>;
};

type ListChanges = {
  live: TreeProjection;
  work: TreeProjection;
  pending: readonly TreeRecord[];
};

export function workTreeChanges({ live, work, pending }: ListChanges): WorkTreeChanges {
  const faults = landingFaults(work, pending);
  return { live, work, pending, faults, folders: changedFolders(live, work, pending, faults) };
}

export function folderChangeOf(tree: WorkTreeChanges, folderId: string): FolderChange | null {
  if (!tree.folders.has(folderId)) return null;
  const records = tree.pending.filter((record) => record.node === folderId);
  if (records.length === 0) return null;
  return folderChange(tree, records);
}

function folderChange(
  { work, live }: Pick<WorkTreeChanges, "work" | "live">,
  records: readonly TreeRecord[],
): FolderChange {
  if (records.some((record) => record.type === "create")) return { kind: "new" };
  if (records.at(-1)?.type === "delete") return { kind: "deleted" };
  const node = records[0]?.node;
  const shown = node === undefined ? undefined : work.nodes.get(node);
  const before = node === undefined ? undefined : live.nodes.get(node);
  const lastUndo = records.findLastIndex((record) => record.undoes !== undefined);
  const move = records.findLast(
    (record, at) => record.type === "move" && record.undoes === undefined && at > lastUndo,
  );
  const was =
    (lastUndo >= 0 || records.some((record) => record.type === "rename")) &&
    before &&
    shown &&
    before.name !== shown.name
      ? before.name
      : null;
  const into =
    move?.type === "move"
      ? move.parent
      : shown && shown.parent !== before?.parent
        ? shown.parent
        : undefined;
  return {
    kind: "changed",
    was,
    moved:
      into === undefined
        ? null
        : into === ROOT
          ? "top"
          : { into: work.nodes.get(into)?.name ?? "" },
  };
}

export function groupByChangedFolder<T extends { documentId: string }>(
  files: readonly T[],
  { work, live, pending, faults, folders }: WorkTreeChanges,
): ChangeGroup<T>[] {
  const byFolder = new Map<string, TreeRecord[]>();
  for (const record of pending) {
    if (!folders.has(record.node)) continue;
    byFolder.set(record.node, [...(byFolder.get(record.node) ?? []), record]);
  }
  const nearest = (from: string | undefined): string | null => {
    let at = from;
    for (let hops = 0; at && at !== ROOT && hops < 10_000; hops += 1) {
      if (byFolder.has(at) && !faults.has(at)) return at;
      at = work.nodes.get(at)?.parent;
    }
    return null;
  };
  const groups = new Map<string, ChangeGroup<T>>();
  for (const [id, records] of byFolder)
    groups.set(id, {
      folder: {
        id,
        name: work.nodes.get(id)?.name ?? "",
        change: folderChange({ work, live }, records),
        fault: faults.get(id) ?? null,
        folders: [id],
      },
      files: [],
      inner: [],
    });
  const loose: T[] = [];
  for (const file of files) {
    const home = nearest(work.nodes.get(file.documentId)?.parent);
    if (home === null) loose.push(file);
    else groups.get(home)?.files.push(file);
  }
  const heads: ChangeGroup<T>[] = [];
  for (const [id, group] of groups) {
    const above = faults.has(id) ? null : nearest(work.nodes.get(id)?.parent);
    if (above === null) heads.push(group);
    else groups.get(above)?.inner.push(group);
  }
  const gather = (group: ChangeGroup<T>): string[] => {
    const inside = group.inner.flatMap(gather);
    if (group.folder) group.folder.folders = [group.folder.id, ...inside];
    return group.folder?.folders ?? inside;
  };
  for (const head of heads) gather(head);
  return [...(loose.length > 0 ? [{ folder: null, files: loose, inner: [] }] : []), ...heads];
}

export type FlattenedChangeItem<T extends { documentId: string }> = { key: string } & (
  | { kind: "folder"; group: ChangeGroup<T>; depth: number }
  | { kind: "file"; file: T; depth: number }
);

export function flattenChangeGroups<T extends { documentId: string }>(
  groups: readonly ChangeGroup<T>[],
  folded: (folderId: string) => boolean,
  depth = 0,
): FlattenedChangeItem<T>[] {
  const items: FlattenedChangeItem<T>[] = [];
  for (const group of groups) {
    if (group.folder) {
      items.push({ key: `folder:${group.folder.id}`, kind: "folder", group, depth });
      if (folded(group.folder.id)) continue;
    }
    const childDepth = group.folder ? depth + 1 : depth;
    for (const file of group.files) {
      items.push({ key: file.documentId, kind: "file", file, depth: childDepth });
    }
    items.push(...flattenChangeGroups(group.inner, folded, childDepth));
  }
  return items;
}

export function landingFaultSentence(fault: LandingFault): string {
  switch (fault.kind) {
    case "inside-itself": {
      const { into } = fault;
      return t`Can't move into ${into}: it is inside this now.`;
    }
    case "gone":
      return t`Can't land: the folder it goes to is gone.`;
  }
}
