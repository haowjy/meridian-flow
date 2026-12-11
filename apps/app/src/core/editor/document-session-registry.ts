import type { DraftId } from "@meridian/contracts";
import type { AccountId, DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { RoomVersion } from "@meridian/document-model";
import type { DocumentSession } from "./document-session";

export type RetainedLiveDocumentReference = Readonly<{
  projectId: ProjectId;
  documentId: DocumentId;
}>;

export type DocumentSessionLease = Readonly<{
  accountId: AccountId;
  projectId: ProjectId;
  documentId: DocumentId;
  room: DocumentRoom;
}>;

export type RoomAcknowledgementScope = Readonly<{
  includesRoom(room: DocumentRoom): boolean;
  required?: readonly RoomAcknowledgement[];
}>;

export type RoomAcknowledgement = Readonly<{ room: DocumentRoom; version: RoomVersion }>;

export interface DocumentSessionRegistryPort {
  admit(projectId: ProjectId, documentId: DocumentId, draftId?: DraftId): DocumentSessionLease;
  ensureReady(): Promise<void>;
  clearLocalCopy(documentId: DocumentId): Promise<void>;
  settleUnsentEdits(timeoutMs: number, options?: { storedCopies?: boolean }): Promise<boolean>;
  observeLocalCopies(observer: (documents: ReadonlySet<DocumentId>) => void): () => void;
  get(lease: DocumentSessionLease): DocumentSession;
  unacknowledgedRooms(
    projectId: ProjectId,
    includes: RoomAcknowledgementScope["includesRoom"],
  ): RoomAcknowledgement[];
  whenSentAcknowledged(
    projectId: ProjectId,
    scope: RoomAcknowledgementScope | readonly RoomAcknowledgement[],
    signal: AbortSignal,
  ): Promise<boolean>;
  restartUnavailableRoom(lease: DocumentSessionLease): Promise<boolean>;
  retain(ownerId: string, leases: Iterable<DocumentSessionLease>): void;
  release(ownerId: string): void;
  observeRetainedLiveDocuments(
    observer: (snapshot: readonly RetainedLiveDocumentReference[]) => void,
  ): () => void;
  observeDroppedTyping(observer: () => void): () => void;
  observeReplacement(roomKey: string, observer: (session: DocumentSession) => void): () => void;
  openSession(room: DocumentRoom): DocumentSession | null;
}
