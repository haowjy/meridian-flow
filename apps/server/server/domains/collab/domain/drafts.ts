import type { DraftId, ProjectId, WorkId } from "@meridian/contracts";
import type { TreeView } from "../../tree/index.js";
import type { Draft, DraftOwnerView, DraftStore } from "./ports/draft-store.js";

export interface Drafts {
  viewForDraft(projectId: ProjectId, draftId: DraftId): Promise<TreeView>;
  resolveForWrite(draftId: DraftId): Promise<Draft | null>;
  ownerOf(draftId: DraftId): Promise<DraftOwnerView | null>;
  readForWrite(draftId: DraftId): Promise<Draft | null>;
  byIds(draftIds: readonly DraftId[]): Promise<Draft[]>;
  namedBy(input: { workId: WorkId; threadIds: readonly string[] }): Promise<DraftId[]>;
}

export function createDrafts(deps: { store: DraftStore }): Drafts {
  const { store } = deps;
  return {
    async viewForDraft(projectId, draftId) {
      const [draft] = await store.byIds([draftId]);
      return draft?.projectId === projectId ? { kind: "draft", draftId } : { kind: "live" };
    },
    async resolveForWrite(draftId) {
      const draft = await store.readForWrite(draftId);
      return draft?.deletedAt ? null : draft;
    },
    ownerOf: (draftId) => store.ownerOf(draftId),
    readForWrite: (draftId) => store.readForWrite(draftId),
    byIds: (draftIds) => store.byIds(draftIds),
    namedBy: (input) => store.namedBy(input),
  };
}
