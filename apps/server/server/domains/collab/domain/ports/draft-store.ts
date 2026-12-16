import type { DraftId, ProjectId, UserId, WorkId } from "@meridian/contracts";
import type { DraftAudience } from "../../../../shared/draft-owner.js";

export type Draft = {
  id: DraftId;
  projectId: ProjectId;
  workId: WorkId | null;
  deletedAt: Date | null;
  createdBy: UserId;
  createdAt: Date;
};

export type DraftOwnerView = {
  draft: Draft;
  handle: string | null;
  /** Set for a No Work draft. */
  audience: DraftAudience | null;
};

export interface DraftStore {
  ownerOf(draftId: DraftId): Promise<DraftOwnerView | null>;
  readForWrite(draftId: DraftId): Promise<Draft | null>;
  byIds(draftIds: readonly DraftId[]): Promise<Draft[]>;
  /** The drafts a purge disposes: the Work's, and No Work drafts named only by chats in the purge. */
  namedBy(input: { workId: WorkId; threadIds: readonly string[] }): Promise<DraftId[]>;
}
