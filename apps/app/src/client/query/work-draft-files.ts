import { addressTitle } from "@meridian/contracts";
import type { DraftItem } from "@meridian/contracts/drafts";
import { readSegment } from "@meridian/contracts/protocol";
import type { TreeView } from "@/core/project-tree/tree-view";
import type { TreeLocation } from "@/lib/tree-address";
import { treeRouteLocation } from "@/lib/tree-address";

export type ReviewFileTarget = {
  documentId: string;
  documentName: string | null;
  contextLocation: TreeLocation | null;
  item: DraftItem;
  draftOnly: boolean;
};

export function projectWorkDraftFiles(
  items: readonly DraftItem[],
  tree: Pick<TreeView, "findDocument"> | null,
  mountAliasByList?: ReadonlyMap<string, string>,
): ReviewFileTarget[] {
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
      const mountAlias =
        baseLocation?.mountAlias ?? (item.listId ? mountAliasByList?.get(item.listId) : undefined);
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
