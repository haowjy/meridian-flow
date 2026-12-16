import type { DraftId, DraftOwner, ProjectId, UserId, WorkId } from "@meridian/contracts";
import type { DraftAudience } from "../../../../shared/draft-owner.js";
import type { WorkWriteOptions } from "../../../projects/index.js";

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
  owner: DraftOwner | null;
  handle: string | null;
  /** Set for a No Work draft. */
  audience: DraftAudience | null;
};

export interface DraftStore {
  ownerOf(draftId: DraftId): Promise<DraftOwnerView | null>;
  ofOwner(owner: DraftOwner): Promise<Draft | null>;
  readForWrite(draftId: DraftId): Promise<Draft | null>;
  byIds(draftIds: readonly DraftId[]): Promise<Draft[]>;
  /** The drafts a purge disposes: the Work's, and the lineages' unless a root outside them names it too. */
  namedBy(input: { workId: WorkId; lineageRootIds: readonly string[] }): Promise<DraftId[]>;
}

export interface DraftWriteBoundary {
  withDraftOwnerForWrite<T>(
    owner: DraftOwner,
    operation: () => Promise<T>,
    options?: WorkWriteOptions,
  ): Promise<T>;
}
