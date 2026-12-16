import type { ThreadId } from "@meridian/contracts/runtime";
import type {
  DocumentObservation,
  FrontierLookup,
  FrontierRooms,
  ReplyMutations,
  ShownBlock,
  StoredEvidence,
} from "../../../shared/model-evidence.js";

export interface DocumentEvidence {
  resultStored(evidence: StoredEvidence): Promise<void>;
  frontiersIn(rooms: FrontierRooms, blockIds: readonly string[]): Promise<RecordedFrontier[]>;
  frontiersByThread(rooms: FrontierRooms, threadId: ThreadId): Promise<RecordedFrontier[]>;
}

export type RecordedFrontier = {
  blockId: string;
  recordedSeq: number;
  snapshot: Uint8Array;
  roomKey: string;
};

export interface FrontierLookups {
  recording: FrontierLookup;
  recordingMany(documentIds: readonly string[]): Promise<ReadonlyMap<string, DocumentObservation>>;
  planning: FrontierLookup;
  planningShown(documentId: string): Promise<readonly ShownBlock[]>;
  reply: ReplyMutations;
}
