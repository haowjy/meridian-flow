import {
  type AgentPackageStatus,
  type AgentsLevel,
  agentsLocationOf,
  agentsRootOf,
} from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { TreeView } from "@/core/project-tree/tree-view";
import { type DragEntry, dragEntry } from "@/features/project/context/entry-drag/entry";
import { statusOf } from "./package-reference";

export function isRemovedImport(pkg: AgentPackageStatus): boolean {
  return (
    pkg.folder !== "" &&
    (pkg.state === "removed" ||
      (pkg.state === "saved" && pkg.savedAt === null && pkg.undoable !== null))
  );
}

export function visibleAgentPackages(
  packages: readonly AgentPackageStatus[] | undefined,
  projectTree: TreeView | null,
  userTree: TreeView | null,
): AgentPackageStatus[] {
  if (!packages) return [];
  return packages.filter((pkg) => {
    if (!isRemovedImport(pkg)) return true;
    const tree = pkg.level === "project" ? projectTree : userTree;
    const folder = tree?.findFolder(`/${agentsRootOf(pkg.level).path}/${pkg.folder}`);
    return (
      !folder || !tree?.descendants(folder.entryId).some((id) => tree.entry(id)?.kind === "file")
    );
  });
}

export function expandDeleteOf(
  packages: readonly AgentPackageStatus[] | undefined,
  tree: TreeView | null,
  level: AgentsLevel,
  entries: readonly DragEntry[],
): readonly DragEntry[] {
  const { scheme } = agentsRootOf(level);
  if (!tree || !packages) return entries;
  const deletingNames = new Set<string>();
  for (const entry of entries) {
    if (entry.ref.kind !== "folder") continue;
    const dir = tree.entry(entry.ref.id);
    if (dir?.kind !== "dir") continue;
    const at = agentsLocationOf(sourceAddress(scheme, dir.path));
    if (!at || !/^packages\/[^/]+$/.test(at.path)) continue;
    const status = statusOf(packages, { level, folder: `${at.path}/` });
    if (status?.import?.title) deletingNames.add(status.import.title);
  }
  if (deletingNames.size === 0) return entries;
  const included = new Set(entries.map((entry) => entry.ref.id));
  const extra: DragEntry[] = [];
  for (const pkg of packages) {
    if (
      pkg.level !== level ||
      pkg.state === "removed" ||
      !pkg.folder ||
      !pkg.import ||
      pkg.import.chosen ||
      pkg.import.requiredBy.length === 0
    ) {
      continue;
    }
    if (!pkg.import.requiredBy.every((name) => deletingNames.has(name))) continue;
    const dir = tree.findFolder(`/.mars/${pkg.folder.replace(/\/$/, "")}`);
    if (!dir || included.has(dir.entryId)) continue;
    included.add(dir.entryId);
    extra.push(dragEntry(dir));
  }
  return extra.length > 0 ? [...entries, ...extra] : entries;
}
