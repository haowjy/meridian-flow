import { draftItemKey } from "@meridian/contracts";
import type { DraftItem } from "@meridian/contracts/drafts";
import { pendingCreates, pendingRecords, replayView } from "@meridian/project-tree";
import type { LoroDoc } from "loro-crdt";
import { useMemo } from "react";
import { draftTreeVersion } from "@/core/project-tree/tree-version";
import { documentTitleFromAddress } from "@/lib/document-title";
import { treeRouteLocation } from "@/lib/tree-address";
import { useTreeList } from "./useProjectTree";
import { useProjectTreesAt } from "./useProjectTrees";

export function useCreatedDrafts(
  projectId: string,
  listed: ReadonlyMap<string, readonly DraftItem[]>,
): ReadonlyMap<string, readonly DraftItem[]> {
  const { snapshot } = useTreeList(projectId ? { kind: "project", projectId } : null);
  const treesAt = useProjectTreesAt(projectId);
  return useMemo(() => {
    const created = new Map<string, readonly DraftItem[]>();
    if (!snapshot) return created;
    for (const [draftId, rows] of listed) {
      const known = new Set(rows.map((row) => row.documentId));
      const candidates = createdDocuments(snapshot.doc, draftId).filter(
        (documentId) => !known.has(documentId),
      );
      if (candidates.length === 0) continue;
      const trees = treesAt(draftTreeVersion(draftId).view);
      created.set(
        draftId,
        candidates.map((documentId): DraftItem => {
          const uri = trees.find(documentId)?.file.uri;
          const location = uri ? treeRouteLocation(uri) : null;
          return {
            draftId,
            itemKey: draftItemKey(draftId, documentId),
            documentId,
            pending: false,
            liveVersion: null,
            changeCount: 0,
            origin: "created",
            isNew: true,
            binary: false,
            wholeItem: true,
            documentName: uri ? documentTitleFromAddress(uri) : null,
            contextLocation: location ? { scheme: location.scheme, path: location.path } : null,
            tree: null,
            actorThreads: [],
            unattributed: false,
            updatedAt: new Date(0).toISOString(),
          };
        }),
      );
    }
    return created;
  }, [listed, snapshot, treesAt]);
}

function createdDocuments(doc: LoroDoc, draftId: string): string[] {
  const created = pendingCreates(pendingRecords(doc, draftId), "document");
  if (created.size === 0) return [];
  const { nodes } = replayView(doc, { draft: draftId });
  return [...created].filter((id) => nodes.get(id)?.trashed === false);
}
