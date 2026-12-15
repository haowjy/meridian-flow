import type { ThreadId, UserId } from "@meridian/contracts/runtime";
import type { FrontierRooms, ShownLink, StoredEvidence } from "../../../shared/model-evidence.js";

export type ForgottenRooms =
  | { room: string }
  | { accountId: UserId; documentIds: readonly string[] };

/**
 * What the model was shown of documents, kept for its next write: a frontier per result block
 * (the document state that block showed, per room) and the links it was shown. A frontier's key
 * is the result block's id, with no foreign key to the block.
 *
 * Two lookup scopes match the two thread lifecycles:
 * - Branched Flow chats use `frontiersIn(rooms, blockIds)` (lineage / credited-block lookup), so
 *   only committed blocks on the active branch are read and rows left behind by a crash are ignored.
 * - Linear external MCP change logs have no branches or compaction and run pure reads without turn
 *   rows, so they use `frontiersByThread(rooms, threadId)` (bounded per room). Reading a row left
 *   behind by a post-commit client disconnect is desirable there: a retried edit plans against the
 *   committed state instead of duplicating the edit.
 *
 * Order is insertion order (`recorded_seq ASC`), so the latest row is the latest shown.
 */
export interface ModelEvidence {
  resultStored(evidence: StoredEvidence): Promise<void>;
  frontiersIn(
    rooms: FrontierRooms,
    blockIds: readonly string[],
  ): Promise<{ blockId: string; recordedSeq: number; snapshot: Uint8Array; roomKey: string }[]>;
  frontiersByThread(
    rooms: FrontierRooms,
    threadId: ThreadId,
  ): Promise<{ blockId: string; recordedSeq: number; snapshot: Uint8Array; roomKey: string }[]>;
  forDocument(threadId: string, documentId: string): Promise<ShownLink[]>;
  forgetThreads(threadIds: readonly ThreadId[]): Promise<void>;
  forgetFrontiers(rooms: ForgottenRooms): Promise<void>;
}
