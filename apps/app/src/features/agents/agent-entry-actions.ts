import {
  type AgentPackageStatus,
  type AgentsLevel,
  agentsLocationOf,
  agentsRootOf,
} from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";
import { folderPlacement } from "@/core/project-tree/tree-actions";
import type { TreeEntry, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { type DragEntry, dragEntry } from "@/features/project/context/entry-drag/entry";
import { statusOf } from "./package-save";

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

export function editCopyOf(
  sourceTree: TreeView,
  projectTree: TreeView,
  scheme: "space" | "home",
  entry: TreeEntry,
) {
  const target = editCopyTarget(scheme, entry, sourceTree);
  if (!target) return null;
  const { sourceEntry, openPath, destDirPath } = target;
  const file = copyFile(sourceTree, sourceEntry.path);
  if (!file) return null;
  if (projectTree.findPath(openPath))
    return { kind: "open" as const, file: copyFile(projectTree, openPath) };
  return {
    kind: "copy" as const,
    sourceEntry,
    openFromId: file.documentId,
    destinationName: destDirPath.split("/").at(-1) ?? "",
    ...folderPlacement(projectTree, destDirPath),
  };
}

function copyFile(tree: TreeView, path: string): TreeFile | undefined {
  const entry = tree.findPath(path);
  if (!entry || entry.kind === "file") return entry ?? undefined;
  const skill = tree.findPath(`${path}/SKILL.md`);
  if (skill?.kind === "file") return skill;
  for (const id of tree.descendants(entry.entryId)) {
    const child = tree.entry(id);
    if (child?.kind === "file") return child;
  }
}

function editCopyTarget(
  scheme: "space" | "home",
  entry: TreeEntry,
  sourceTree: TreeView,
): {
  sourceEntry: TreeEntry;
  destDirPath: string;
  openPath: string;
} | null {
  const at = agentsLocationOf(sourceAddress(scheme, entry.path));
  if (!at) return null;
  if (scheme === "space" && !at.path.startsWith("packages/")) return null;
  if (entry.kind === "file") {
    const agent = /^(?:packages\/[^/]+\/)?agents\/([^/]+)\.md$/.exec(at.path)?.[1];
    if (agent) {
      return {
        sourceEntry: entry,
        destDirPath: "/.mars/agents",
        openPath: `/.mars/agents/${agent}.md`,
      };
    }
    const skill = /^(?:packages\/[^/]+\/)?skills\/([^/]+)\/SKILL\.md$/.exec(at.path)?.[1];
    if (skill) {
      const folder = sourceTree.entry(entry.parentId);
      if (folder?.kind !== "dir") return null;
      return {
        sourceEntry: folder,
        destDirPath: "/.mars/skills",
        openPath: `/.mars/skills/${skill}`,
      };
    }
    return null;
  }
  const skill = /^(?:packages\/[^/]+\/)?skills\/([^/]+)$/.exec(at.path)?.[1];
  if (!skill) return null;
  return {
    sourceEntry: entry,
    destDirPath: "/.mars/skills",
    openPath: `/.mars/skills/${skill}`,
  };
}
