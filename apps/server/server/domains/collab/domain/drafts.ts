import type { DraftId, DraftOwner, ProjectId, WorkId } from "@meridian/contracts";
import type { TreeView } from "../../context/tree/tree-view.js";
import type { WorkWriteOptions } from "../../projects/index.js";
import type { Draft, DraftOwnerView, DraftStore, DraftWriteBoundary } from "./ports/draft-store.js";

export interface Drafts {
  viewForOwner(
    owner: DraftOwner | null,
    selected?: { draftId: DraftId; projectId: ProjectId },
  ): Promise<TreeView>;
  resolveForWrite(owner: DraftOwner, draftId: DraftId, options?: WorkWriteOptions): Promise<Draft>;
  ownerOf(draftId: DraftId): Promise<DraftOwnerView | null>;
  ofOwner(owner: DraftOwner): Promise<Draft | null>;
  readForWrite(draftId: DraftId): Promise<Draft | null>;
  byIds(draftIds: readonly DraftId[]): Promise<Draft[]>;
  namedBy(input: { workId: WorkId; lineageRootIds: readonly string[] }): Promise<DraftId[]>;
}

class OwnerWithoutDraftError extends Error {
  constructor(readonly owner: DraftOwner) {
    super(`No draft is named by ${JSON.stringify(owner)}`);
    this.name = "OwnerWithoutDraftError";
  }
}

export function createDrafts(deps: { store: DraftStore; boundary: DraftWriteBoundary }): Drafts {
  const { store } = deps;
  return {
    async viewForOwner(owner, selected) {
      if (selected) {
        const [draft] = await store.byIds([selected.draftId]);
        return draft?.projectId === selected.projectId && !draft.deletedAt
          ? { kind: "draft", draftId: draft.id }
          : { kind: "live" };
      }
      if (owner === null) return { kind: "live" };
      const draft = await store.ofOwner(owner);
      return draft ? { kind: "draft", draftId: draft.id } : { kind: "live" };
    },
    resolveForWrite(owner, draftId, options) {
      return deps.boundary.withDraftOwnerForWrite(
        owner,
        async () => {
          const named = await store.readForWrite(draftId);
          if (named && !named.deletedAt && ownedBy(named, owner)) return named;
          const fallback = await store.ofOwner(owner);
          const locked = fallback ? await store.readForWrite(fallback.id) : null;
          if (!locked) throw new OwnerWithoutDraftError(owner);
          return locked;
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
