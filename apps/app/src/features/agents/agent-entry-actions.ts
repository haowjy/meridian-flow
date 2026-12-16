import { type AgentPackageStatus, agentsRootOf } from "@meridian/contracts/agents";
import type { TreeView } from "@/core/project-tree/tree-view";

export function isRemovedImport(pkg: AgentPackageStatus): boolean {
  return pkg.folder !== "" && pkg.state === "removed";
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
