import { addressTitle } from "@meridian/contracts";
import type { DraftItem, DraftListScope } from "@meridian/contracts/drafts";
import { readSegment, type SpaceMountSummary } from "@meridian/contracts/protocol";
import type { TreeView } from "@/core/project-tree/tree-view";
import type { TreeLocation } from "@/lib/tree-address";
import { treeRouteLocation } from "@/lib/tree-address";

export type ReviewFileTarget = {
  documentId: string;
  documentName: string | null;
  contextLocation: TreeLocation | null;
  item: DraftItem;
  draftOnly: boolean;
  canApply: boolean;
  canDiscard: boolean;
};

export type DraftMountSource = {
  mounts: readonly Pick<SpaceMountSummary, "targetSpaceId" | "alias">[];
  personalMount?: Pick<SpaceMountSummary, "targetSpaceId" | "alias"> | null;
};

export function projectWorkDraftFiles(
  items: readonly DraftItem[],
  lists: readonly DraftListScope[] | undefined,
  tree: Pick<TreeView, "findDocument"> | null,
  mounts?: DraftMountSource | null,
): ReviewFileTarget[] {
  const scopesByList = lists ? new Map(lists.map((scope) => [scope.listId, scope])) : undefined;
  const mountAliasByList = new Map<string, string>();
  if (lists?.length && mounts) {
    const aliasBySpace = new Map(mounts.mounts.map((mount) => [mount.targetSpaceId, mount.alias]));
    if (mounts.personalMount) {
      aliasBySpace.set(mounts.personalMount.targetSpaceId, mounts.personalMount.alias);
    }
    for (const scope of lists) {
      if (scope.scope !== "attached" || !scope.targetSpaceId) continue;
      const alias = aliasBySpace.get(scope.targetSpaceId);
      if (alias) mountAliasByList.set(scope.listId, alias);
    }
  }
  return sortDraftFiles(
    items.map((item) => {
      const live = tree?.findDocument(item.documentId);
      const location = live ? treeRouteLocation(live.uri) : null;
      const movedFrom = item.tree?.movedFrom;
      const baseLocation: TreeLocation | null = location
        ? {
            scheme: location.scheme,
            path: location.path,
            ...(location.mountAlias ? { mountAlias: location.mountAlias } : {}),
          }
        : (movedFrom ?? item.contextLocation);
      const mountAlias = baseLocation?.mountAlias ?? mountAliasByList.get(item.listId);
      const scope = scopesByList?.get(item.listId);
      return {
        documentId: item.documentId,
        documentName: movedFrom
          ? item.documentName
          : live
            ? (addressTitle(live.uri) ?? item.documentName)
            : item.documentName,
        contextLocation: baseLocation
          ? { ...baseLocation, ...(mountAlias ? { mountAlias } : {}) }
          : null,
        item,
        draftOnly: item.isNew,
        canApply: scope?.canApply ?? false,
        canDiscard: scope?.canDiscard ?? false,
      };
    }),
  );
}

export function sortDraftFiles<
  T extends {
    documentId: string;
    documentName: string | null;
    contextLocation: TreeLocation | null;
  },
>(files: readonly T[]): T[] {
  const key = (file: T) =>
    (
      file.documentName ??
      documentBasename(file.contextLocation?.path) ??
      file.documentId
    ).toLowerCase();
  return [...files].sort(
    (left, right) =>
      key(left).localeCompare(key(right)) || left.documentId.localeCompare(right.documentId),
  );
}

export function documentBasename(contextPath: string | null | undefined): string | null {
  if (!contextPath) return null;
  const trimmed = contextPath.replace(/\/+$/, "");
  const base = readSegment(trimmed.slice(trimmed.lastIndexOf("/") + 1)).name;
  return base.length > 0 ? base : null;
}
