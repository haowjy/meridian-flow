import type { DraftId } from "@meridian/contracts";
import type { TurnReceiptChip } from "@meridian/contracts/protocol";
import type { DocumentId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { FileDestination } from "../../file-policy/index.js";
import type { TurnReceiptStateStore } from "./turn-receipt.js";

export type TurnEditedDocumentId = (
  | { documentId: DocumentId; scope: "live" }
  | { documentId: DocumentId; scope: "draft"; draft: DraftId; ownerHandle: string | null }
) & {
  block?: string;
};

type TurnRowLocation = {
  uri: string;
  tree?: true;
  removed?: true;
  placement?: TreePlacement;
};

export type TurnEditedDocument = TurnEditedDocumentId & TurnRowLocation;

export type TurnTreeAddress = {
  nodeId: string;
  draft: DraftId | null;
  at: string | null;
};

export type TurnFolderTarget = TurnTreeAddress & { at: string };
export type TurnTreeFolder = Pick<TurnFolderTarget, "nodeId" | "draft"> & TurnRowLocation;

export type TreePlacement = readonly string[];

export type TreePlace = { placement: TreePlacement; uri: string; deleted: boolean };

export function turnEditDestination(target: TurnEditedDocumentId): FileDestination {
  return target.scope === "draft"
    ? { kind: "draft", draftId: target.draft, ownerHandle: target.ownerHandle }
    : { kind: "live" };
}

export type TurnLiveLineageDocumentStore = {
  listEditedDocumentIdsForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnEditedDocumentId[]>;
  listFolderTargetsForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnFolderTarget[]>;
  placesOf(
    threadId: ThreadId,
    kind: "document" | "folder",
    nodes: readonly { nodeId: string; draft: DraftId | null }[],
  ): Promise<Map<string, TreePlace>>;
  listTreeAddressesForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnTreeAddress[]>;
};

export type TurnLiveLineageReadModel = {
  listEditedDocumentsForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnEditedDocument[]>;
  listFoldersForTurn(threadId: ThreadId, turnId: TurnId): Promise<TurnTreeFolder[]>;
  getDocumentAndTreeChip(threadId: ThreadId, turnId: TurnId): Promise<TurnReceiptChip | null>;
};

export function createTurnLiveLineageReadModel(deps: {
  store: TurnLiveLineageDocumentStore;
  receiptStore?: TurnReceiptStateStore;
}): TurnLiveLineageReadModel {
  const { store } = deps;
  return {
    async listEditedDocumentsForTurn(threadId, turnId) {
      const targets = await store.listEditedDocumentIdsForTurn(threadId, turnId);
      if (!targets.length) return [];
      const nodes = targets.map((target) => ({
        nodeId: target.documentId,
        draft: target.scope === "draft" ? target.draft : null,
      }));
      const [places, entries] = await Promise.all([
        store.placesOf(threadId, "document", nodes),
        store.listTreeAddressesForTurn(threadId, turnId),
      ]);
      const historical = new Map(entries.map((entry) => [treePlaceKey(entry), entry.at]));
      return targets.flatMap((target, index) => {
        const key = treePlaceKey(nodes[index]);
        const location = rowLocation(places.get(key), historical.get(key));
        return location
          ? [{ ...target, ...location, ...(historical.has(key) ? { tree: true } : {}) }]
          : [];
      });
    },

    async listFoldersForTurn(threadId, turnId) {
      const folders = await store.listFolderTargetsForTurn(threadId, turnId);
      const places = await store.placesOf(threadId, "folder", folders);
      return folders.flatMap(({ at, ...folder }) => {
        const location = rowLocation(places.get(treePlaceKey(folder)), at);
        return location ? [{ ...folder, ...location, tree: true }] : [];
      });
    },

    async getDocumentAndTreeChip(threadId, turnId) {
      return deps.receiptStore?.getDocumentAndTreeChip(threadId, turnId) ?? null;
    },
  };
}

function rowLocation(
  place: TreePlace | undefined,
  lastAddress: string | null | undefined,
): TurnRowLocation | null {
  const uri = place?.uri ?? lastAddress;
  if (!uri) return null;
  return place && !place.deleted ? { uri, placement: place.placement } : { uri, removed: true };
}

export function treePlaceKey(at: { nodeId: string; draft: DraftId | null }): string {
  return `${at.nodeId}:${at.draft}`;
}
