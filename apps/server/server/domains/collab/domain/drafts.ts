import type { DraftId, DraftOwner, ProjectId, WorkId } from "@meridian/contracts";
import type { TreeView } from "../../context/tree/tree-view.js";
import type { WorkWriteOptions } from "../../projects/index.js";
import type { Draft, DraftOwnerView, DraftStore, DraftWriteBoundary } from "./ports/draft-store.js";

export interface Drafts {
  viewForDraft(projectId: ProjectId, draftId: DraftId): Promise<TreeView>;
  resolveForWrite(
    owner: DraftOwner,
    draftId: DraftId,
    options?: WorkWriteOptions,
  ): Promise<Draft | null>;
  ownerOf(draftId: DraftId): Promise<DraftOwnerView | null>;
  ofOwner(owner: DraftOwner): Promise<Draft | null>;
  readForWrite(draftId: DraftId): Promise<Draft | null>;
  byIds(draftIds: readonly DraftId[]): Promise<Draft[]>;
  namedBy(input: { workId: WorkId; lineageRootIds: readonly string[] }): Promise<DraftId[]>;
}

export function createDrafts(deps: { store: DraftStore; boundary: DraftWriteBoundary }): Drafts {
  const { store } = deps;
  return {
    async viewForDraft(projectId, draftId) {
      const [draft] = await store.byIds([draftId]);
      return draft?.projectId === projectId ? { kind: "draft", draftId } : { kind: "live" };
    },
    resolveForWrite(owner, draftId, options) {
      return deps.boundary.withDraftOwnerForWrite(
        owner,
        async () => {
          const named = await store.readForWrite(draftId);
          if (named && !named.deletedAt && ownedBy(named, owner)) return named;
          const fallback = await store.ofOwner(owner);
          return fallback ? store.readForWrite(fallback.id) : null;
        },
        options,
      );
    },
    ownerOf: (draftId) => store.ownerOf(draftId),
    ofOwner: (owner) => store.ofOwner(owner),
    readForWrite: (draftId) => store.readForWrite(draftId),
    byIds: (draftIds) => store.byIds(draftIds),
    namedBy: (input) => store.namedBy(input),
  };
}

const ownedBy = (draft: Draft, owner: DraftOwner) =>
  owner.kind === "work" ? draft.workId === owner.workId : draft.workId === null;
