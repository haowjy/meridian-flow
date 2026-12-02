import type { DraftId } from "@meridian/contracts";
import type { TurnLiveLineageDocumentItem, TurnReceiptChip } from "@meridian/contracts/protocol";
import type { DocumentId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { FileDestination } from "../../file-policy/index.js";
import type { TurnReceiptStateStore } from "./turn-receipt.js";

export type TurnEditedDocumentId = (
  | { documentId: DocumentId; scope: "live" }
  | { documentId: DocumentId; scope: "draft"; draft: DraftId; ownerHandle: string | null }
) & {
  block?: string;
};

export type TurnEditedDocument = TurnEditedDocumentId & {
  uri: string;
  tree?: TurnLiveLineageDocumentItem["tree"];
  placement?: TreePlacement;
  removed?: true;
};

export type TurnTreeEntry = {
  documentId: DocumentId;
  draft: DraftId | null;
  op: "create" | "move" | "delete" | "restore";
  shownAt: string | null;
  landedAt: string | null;
  undone: boolean;
};

export type LiveLineageDocument = TurnEditedDocument & { scope: "live" };

export type TurnTreeFolder = {
  nodeId: string;
  draft: DraftId | null;
  at: string;
  tree?: TurnLiveLineageDocumentItem["tree"];
  placement?: TreePlacement;
};

export type TurnFolderTarget = { nodeId: string; draft: DraftId | null; shownAt: string };

export type TreePlacement = readonly string[];

export type TreePlace = { placement: TreePlacement; uri?: string };

export function turnEditDestination(target: TurnEditedDocumentId): FileDestination {
  return target.scope === "draft"
    ? { kind: "draft", draftId: target.draft, ownerHandle: target.ownerHandle }
    : { kind: "live" };
}

export type TurnLiveLineageDocumentStore = {
  listLiveDocumentIdsForTurn(threadId: ThreadId, turnId: TurnId): Promise<DocumentId[]>;
  listEditedDocumentIdsForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnEditedDocumentId[]>;
  listFolderTargetsForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnFolderTarget[]>;
  placesOf(
    nodes: readonly { nodeId: string; draftId: string | null }[],
  ): Promise<Map<string, TreePlace>>;
  listTreeEntriesForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnTreeEntry[]>;
};

export type TurnLiveLineageReadModel = {
  listLiveDocumentsForTurn(threadId: ThreadId, turnId: TurnId): Promise<LiveLineageDocument[]>;
  listEditedDocumentsForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnEditedDocument[]>;
  listFoldersForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnTreeFolder[]>;
  getDocumentAndTreeChip(threadId: ThreadId, turnId: TurnId): Promise<TurnReceiptChip | null>;
};

export function createTurnLiveLineageReadModel(deps: {
  store: TurnLiveLineageDocumentStore;
  receiptStore?: TurnReceiptStateStore;
  resolveDocumentUri(documentId: DocumentId): Promise<string | null>;
  resolveLastDocumentUri(documentId: DocumentId, draftId?: DraftId): Promise<string | null>;
}): TurnLiveLineageReadModel {
  return {
    async listLiveDocumentsForTurn(threadId, turnId) {
      const [documentIds, entries] = await Promise.all([
        deps.store.listLiveDocumentIdsForTurn(threadId, turnId),
        deps.store.listTreeEntriesForTurn(threadId, turnId),
      ]);
      const documents = await resolveDocuments(
        documentIds.map((documentId) => ({ documentId, scope: "live" as const })),
        new Map(),
        createAddresses(entries),
      );
      return documents.filter(
        (document): document is LiveLineageDocument => document.scope === "live",
      );
    },

    async listEditedDocumentsForTurn(threadId, turnId) {
      const [targets, entries] = await Promise.all([
        deps.store.listEditedDocumentIdsForTurn(threadId, turnId),
        deps.store.listTreeEntriesForTurn(threadId, turnId),
      ]);
      const changes = treeChanges(entries);
      const documents = await resolveDocuments(targets, changes, createAddresses(entries));
      const draftOf = (document: TurnEditedDocument) =>
        document.scope === "draft" ? document.draft : null;
      const places = await deps.store.placesOf(
        documents.map((document) => ({
          nodeId: document.documentId,
          draftId: draftOf(document),
        })),
      );
      return documents.map((document) => {
        const tree = changes.get(treeLineKey(document))?.tree;
        const placement = places.get(`${document.documentId}:${draftOf(document)}`)?.placement;
        return {
          ...document,
          ...(tree ? { tree } : {}),
          ...(placement ? { placement } : {}),
        };
      });
    },

    async listFoldersForTurn(threadId, turnId) {
      const [folders, entries] = await Promise.all([
        deps.store.listFolderTargetsForTurn(threadId, turnId),
        deps.store.listTreeEntriesForTurn(threadId, turnId),
      ]);
      const changes = treeChanges(entries);
      const made = createAddresses(entries);
      const places = await deps.store.placesOf(
        folders.map((folder) => ({ nodeId: folder.nodeId, draftId: folder.draft })),
      );
      return folders.map(({ shownAt, ...folder }) => {
        const key = treeLineKey({ documentId: folder.nodeId, draft: folder.draft });
        const change = changes.get(key);
        const place = places.get(`${folder.nodeId}:${folder.draft}`);
        const at =
          (change?.tree === "deleted" ? change.at : place?.uri) ??
          change?.at ??
          made.get(key) ??
          shownAt;
        return {
          ...folder,
          at,
          ...(change ? { tree: change.tree } : {}),
          ...(place ? { placement: place.placement } : {}),
        };
      });
    },

    async getDocumentAndTreeChip(threadId, turnId) {
      return deps.receiptStore?.getDocumentAndTreeChip(threadId, turnId) ?? null;
    },
  };

  async function resolveDocuments(
    documentIds: readonly TurnEditedDocumentId[],
    changes: ReadonlyMap<string, TreeChange> = new Map(),
    createdAt: ReadonlyMap<string, string> = new Map(),
  ): Promise<TurnEditedDocument[]> {
    const documents = await Promise.all(
      documentIds.map(async (document): Promise<TurnEditedDocument | null> => {
        const change = changes.get(treeLineKey(document));
        if (change?.tree === "deleted") return { ...document, uri: change.at };
        if (document.scope === "draft") {
          const uri = await deps.resolveLastDocumentUri(document.documentId, document.draft);
          if (uri) return { ...document, uri };
          const removedAt = change?.at ?? createdAt.get(treeLineKey(document));
          return removedAt ? { ...document, uri: removedAt, removed: true } : null;
        }
        const uri = await deps.resolveDocumentUri(document.documentId);
        if (uri) return { ...document, uri };
        const removedAt =
          (await deps.resolveLastDocumentUri(document.documentId)) ??
          change?.at ??
          createdAt.get(treeLineKey(document));
        return removedAt ? { ...document, uri: removedAt, removed: true } : null;
      }),
    );
    return documents.filter((document): document is TurnEditedDocument => document !== null);
  }
}

function createAddresses(entries: readonly TurnTreeEntry[]): ReadonlyMap<string, string> {
  return new Map(
    entries.flatMap((entry) =>
      entry.op === "create" && entry.shownAt ? [[treeLineKey(entry), entry.shownAt]] : [],
    ),
  );
}

function treeLineKey(
  target: TurnEditedDocumentId | { documentId: string; draft: DraftId | null },
): string {
  const draft = "scope" in target ? (target.scope === "draft" ? target.draft : null) : target.draft;
  return draft ? `${target.documentId}:${draft}` : target.documentId;
}

type TreeChange = { tree: "changed" | "deleted"; at: string };

function treeChanges(entries: readonly TurnTreeEntry[]): Map<string, TreeChange> {
  const changes = new Map<string, TreeChange>();
  for (const entry of entries) {
    const at = entry.landedAt ?? entry.shownAt;
    if (entry.undone || !at) continue;
    changes.set(treeLineKey(entry), { tree: entry.op === "delete" ? "deleted" : "changed", at });
  }
  return changes;
}
