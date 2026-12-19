import type { DraftId } from "@meridian/contracts";
import { addressTitle, type DraftItemKey, draftItemKey } from "@meridian/contracts";
import type { Filetype } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { DraftDocumentTree, DraftTreeStateReader } from "./ports/draft-tree-state.js";
import type { WorkDraftTextChanges } from "./ports/work-draft-pending-store.js";

export type DraftReviewItem = {
  draftId: DraftId;
  itemKey: DraftItemKey;
  documentId: DocumentId;
  listId: string;
  pending: boolean;
  changeCount: number;
  origin: "created" | "edited";
  isNew: boolean;
  binary: boolean;
  filetype?: Filetype;
  documentName: string | null;
  path: string | null;
  wholeItem: boolean;
  tree: { movedFrom: string | null; deleted: boolean } | null;
  actorThreadIds: string[];
  unattributed: boolean;
  updatedAt: Date;
};

export type ResolvedDraftItem = { item: DraftReviewItem; listed: boolean };

export interface DraftReviewItems {
  list(draftId: DraftId, lists?: readonly string[]): Promise<DraftReviewItem[]>;
  resolve(draftId: DraftId, documentId: DocumentId): Promise<ResolvedDraftItem | null>;
}

export function createDraftReviewItems(deps: {
  tree: DraftTreeStateReader;
  text(
    draftId: DraftId,
    documentIds?: readonly DocumentId[],
    lists?: readonly string[],
  ): Promise<readonly WorkDraftTextChanges[]>;
  treeActors(
    draftId: DraftId,
    documentIds: readonly DocumentId[],
  ): Promise<ReadonlyMap<DocumentId, readonly string[]>>;
}): DraftReviewItems {
  async function items(
    draftId: DraftId,
    documentIds?: readonly DocumentId[],
    lists?: readonly string[],
  ): Promise<ResolvedDraftItem[]> {
    if (lists?.length === 0) return [];
    const text = await deps.text(draftId, documentIds, lists);
    const textOf = new Map(text.map((changes) => [changes.documentId, changes]));
    const nodes = await deps.tree.read(
      draftId,
      text.map((changes) => changes.documentId),
      documentIds,
      lists,
    );
    const treeActors = await deps.treeActors(
      draftId,
      nodes.filter(({ change }) => change).map(({ documentId }) => documentId),
    );
    const resolved = nodes.map((node) => ({
      item: toItem(
        draftId,
        node,
        textOf.get(node.documentId),
        treeActors.get(node.documentId) ?? [],
      ),
      listed: node.pending,
    }));
    return resolved.sort((a, b) => (a.item.path ?? "").localeCompare(b.item.path ?? ""));
  }

  return {
    async list(draftId, lists) {
      return (await items(draftId, undefined, lists))
        .filter(({ listed }) => listed)
        .map(({ item }) => item);
    },
    async resolve(draftId, documentId) {
      const resolved = await items(draftId, [documentId]);
      return resolved.find(({ item }) => item.documentId === documentId) ?? null;
    },
  };
}

function toItem(
  draftId: DraftId,
  node: DraftDocumentTree,
  text: WorkDraftTextChanges | undefined,
  treeActorThreadIds: readonly string[],
): DraftReviewItem {
  const path = node.uri;
  return {
    draftId,
    itemKey: draftItemKey(draftId, node.documentId),
    documentId: node.documentId,
    listId: node.listId,
    origin: node.origin,
    isNew: node.isNew,
    binary: node.binary,
    ...(node.filetype ? { filetype: node.filetype } : {}),
    wholeItem: node.isNew || node.binary,
    tree: node.change
      ? {
          movedFrom: node.change === "moving" ? node.movedFromUri : null,
          deleted: node.change === "deleting",
        }
      : null,
    pending: text !== undefined,
    changeCount: text?.changeCount ?? 0,
    documentName: addressTitle(path),
    path,
    actorThreadIds: [...new Set([...(text?.writers.threadIds ?? []), ...treeActorThreadIds])],
    unattributed: text?.writers.unattributed ?? false,
    updatedAt: text?.updatedAt ?? new Date(),
  };
}
