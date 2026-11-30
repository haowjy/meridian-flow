import type { DocumentRemovalRecord, DocumentRoom } from "@meridian/contracts/protocol";
import type { RoomDocs, StoredEdit } from "@meridian/document-model";
import type { DocumentRooms, RoomOrigin } from "@meridian/document-model/rooms";
import type { DocCursor } from "@meridian/loro-prosemirror";
import type { PMNode } from "@meridian/markup";
import type { StoredDelta } from "../tool/delta.js";
import type { MutationActor, WriteContext } from "../tool/types.js";

export class DocumentNotFoundError extends Error {
  readonly docId: string;
  readonly removal?: DocumentRemovalRecord;

  constructor(
    docId: string,
    message = `Document not found: ${docId}`,
    options: { removal?: DocumentRemovalRecord } = {},
  ) {
    super(message);
    this.name = "DocumentNotFoundError";
    this.docId = docId;
    if (options.removal) this.removal = options.removal;
  }
}

export function isDocumentNotFoundError(cause: unknown): cause is DocumentNotFoundError {
  return cause instanceof DocumentNotFoundError;
}

export interface AgentRoomRead {
  room: DocumentRoom;
  docs: RoomDocs;
}

export interface AgentWriteRecord {
  documentId: string;
  room: DocumentRoom;
  edit: StoredEdit;
  wId: number;
  toolCallId?: string;
  threadId: string;
  turnId: string | null;
  authoringResponseId?: string;
  actor: MutationActor;
  delta: StoredDelta | null;
}

export interface AgentEditRooms {
  readRoom(documentId: string, context: WriteContext): Promise<AgentRoomRead>;

  save(
    room: DocumentRoom,
    batch: Uint8Array,
    record: AgentWriteRecord,
    context: WriteContext,
    caret: DocCursor | null,
  ): Promise<void>;
}

export interface AgentEditRoomsHost<Tx> {
  roomFor(documentId: string, context: WriteContext): Promise<DocumentRoom>;
  transaction(): Tx;
  origin: RoomOrigin;
  recordWrite(tx: Tx, record: AgentWriteRecord, context: WriteContext): Promise<void>;
  wrote(record: AgentWriteRecord, caret: DocCursor | null): void;
}

export function agentEditRooms<Tx>(
  rooms: DocumentRooms<Tx>,
  host: AgentEditRoomsHost<Tx>,
): AgentEditRooms {
  return {
    async readRoom(documentId, context) {
      const room = await host.roomFor(documentId, context);
      return { room, docs: await rooms.read(room) };
    },
    async save(room, batch, record, context, caret) {
      const tx = host.transaction();
      await rooms.commit(tx, room, batch, host.origin);
      await host.recordWrite(tx, record, context);
      host.wrote(record, caret);
    },
  };
}

export interface DocumentCut {
  version: Uint8Array;
  blocks: readonly PMNode[];
}
