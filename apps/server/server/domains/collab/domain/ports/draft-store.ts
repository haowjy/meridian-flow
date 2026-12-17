import type { DraftId, ProjectId, UserId, WorkId } from "@meridian/contracts";

export type Draft = {
  id: DraftId;
  projectId: ProjectId;
  workId: WorkId;
  deletedAt: Date | null;
  createdBy: UserId;
  createdAt: Date;
};

export type DraftOwnerView = {
  draft: Draft;
  handle: string | null;
};

export interface DraftStore {
  ownerOf(draftId: DraftId): Promise<DraftOwnerView | null>;
  readForWrite(draftId: DraftId): Promise<Draft | null>;
  byIds(draftIds: readonly DraftId[]): Promise<Draft[]>;
  /** The drafts a Work purge disposes. */
  namedBy(input: { workId: WorkId; threadIds: readonly string[] }): Promise<DraftId[]>;
}
