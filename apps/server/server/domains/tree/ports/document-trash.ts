import type { DocumentId, ProjectId, UserId } from "@meridian/contracts";
import type {
  DocumentTrashEntry,
  EmptyTrashResponse,
  TrashEntryFacts,
  TrashPurgeTarget,
} from "@meridian/contracts/protocol";

export type DocumentPurgeDisposal = {
  /**
   * Checks the documents under their owner's write key and answers `pending` when a Work still has a reviewable change to one of
   * them (the purge waits). Otherwise their rooms close once the caller commits, so nothing
   * writes the documents once their content is released.
   */
  settle(documentIds: readonly DocumentId[]): Promise<"pending" | "closed">;
};

export type DocumentTrash = {
  retained(
    projectId: ProjectId,
    documentIds: readonly DocumentId[],
    userId: UserId,
  ): Promise<ReadonlySet<DocumentId>>;
  retainedAtUris(
    projectId: ProjectId,
    uris: readonly string[],
    userId: UserId,
    scope?: { workId?: string | null; rootThreadId?: string | null },
  ): Promise<ReadonlyMap<string, DocumentId>>;
  list(projectId: ProjectId, userId: UserId): Promise<readonly TrashEntryFacts[]>;
  read(
    projectId: ProjectId,
    documentId: DocumentId,
    userId: UserId,
  ): Promise<DocumentTrashEntry | null>;
  wasPurged(projectId: ProjectId, documentId: DocumentId, userId: UserId): Promise<boolean>;
  empty(
    projectId: ProjectId,
    entries: readonly TrashPurgeTarget[],
    userId: UserId,
  ): Promise<EmptyTrashResponse>;
  purge(): Promise<number>;
};
