import type { StoredDelta } from "@meridian/agent-edit/integration";
import type { DocumentId, EditOrigin, LinkView, ThreadId, TurnId } from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { DocumentRemovalRecord, DocumentRoom } from "@meridian/contracts/protocol";
import type { RoomDocs, StoredEdit } from "@meridian/document-model";
import type { Principal } from "../../file-policy/index.js";
import type { InverseStep } from "./inverse-stream.js";
import { createModelInversePolicy } from "./model-inverse-policy.js";

type EditKind = "write" | "undo" | "revert" | "apply" | "discard";
export type EditTarget = { editId: string; ordinal: number };

export type StoredInversePart = {
  id: number;
  editId: string;
  ordinal: number;
  kind: EditKind;
  actionId?: string | null;
  targets: EditTarget[];
  documentId: DocumentId;
  threadId: ThreadId | null;
  turnId: TurnId | null;
  responseId: string | null;
  toolCallId: string | null;
  actor: "agent" | "human" | "system";
  wId: number | null;
  origin: EditOrigin;
  room: DocumentRoom;
  delta: StoredDelta | null;
  edit: StoredEdit | null;
};
export type TurnInverseReadQuery = {
  threadId: ThreadId;
  turnId?: TurnId;
  responseIdentity?: import("@meridian/contracts").ResponseAuthorship;
  toolCallId?: string;
  model?: boolean;
  documentIds?: DocumentId[];
  path?: string;
  principal?: Principal;
  view?: LinkView;
};
export type TurnInverseQuery = TurnInverseReadQuery & {
  projectId: string;
};
export type CapturedRoom = {
  room: DocumentRoom;
  docs?: RoomDocs;
  closed: ClosedOwnerWhy | null;
};
export type InverseDocument = {
  documentId: DocumentId;
  uri: string;
  room: DocumentRoom;
  rooms: ReadonlyMap<string, CapturedRoom>;
  removal: DocumentRemovalRecord | null;
  history: StoredInversePart[];
  copies: boolean;
};
export type InverseSelection<T> = {
  steps: { document: InverseDocument; step: InverseStep }[];
  value: T;
};
export type InverseCommitted = {
  handles: string[];
  updates: Uint8Array[];
  inManuscript: boolean;
};
export interface TurnInverseStore {
  read<T>(
    query: TurnInverseReadQuery,
    use: (documents: InverseDocument[]) => Promise<T>,
  ): Promise<T>;
  run<T>(
    input: { query: TurnInverseQuery; kind: "undo" | "revert" },
    select: (documents: InverseDocument[]) => Promise<InverseSelection<T>>,
  ): Promise<{ value: T; committed: InverseCommitted | null }>;
  readHistory(documentId: DocumentId, threadId: string): Promise<StoredInversePart[]>;
}
export const createTurnInverseService = createModelInversePolicy;

export type TurnInverseService = ReturnType<typeof createTurnInverseService>;
