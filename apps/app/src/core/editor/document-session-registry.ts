import type { DraftId } from "@meridian/contracts";
import type { AccountId, DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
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
  includes(room: DocumentRoom): boolean;
  storedCopies?: true;
}>;

export interface DocumentSessionRegistryPort {
  admit(projectId: ProjectId, documentId: DocumentId, draftId?: DraftId): DocumentSessionLease;
  clearLocalCopy(documentId: DocumentId): Promise<void>;
  settleUnsentEdits(timeoutMs: number, options?: { storedCopies?: boolean }): Promise<boolean>;
  observeLocalCopies(observer: (documents: ReadonlySet<DocumentId>) => void): () => void;
  get(lease: DocumentSessionLease): DocumentSession;
  whenSentAcknowledged(projectId: ProjectId, scope: RoomAcknowledgementScope): Promise<void>;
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
