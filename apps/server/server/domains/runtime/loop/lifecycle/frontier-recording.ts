import {
  type AgentEditResultV1,
  createReplyMutations,
  documentObservation,
  type FrontierLookup,
  isAgentEditResultEnvelope,
  type ShownBlock,
} from "@meridian/agent-edit/integration";
import type { DocumentId, ProjectId, TurnBlockId } from "@meridian/contracts";
import { type DocumentRevisionEvidence, parseLoroRoomName } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Block, JsonValue, Turn } from "@meridian/contracts/threads";
import {
  type DocumentObservation,
  evidenceFrontiers,
  instructionRoomKey,
  type ResultEvidence,
  TREE_NAMES_ROOM,
} from "../../../../shared/model-evidence.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../../observability/index.js";
import type { BlockRepository } from "../../../threads/index.js";
import type {
  DocumentEvidence,
  FrontierLookups,
  RecordedFrontier,
} from "../../ports/document-evidence.js";

import { type GrepToolResult, isGrepResult } from "../../tools/grep-result.js";
import { LOOP_RUNNER } from "../controls/thread-setup.js";

export interface FrontierRecordingDeps {
  documentEvidence: DocumentEvidence;
  eventSink: EventSink;
}

export async function recordStoredResult(
  deps: FrontierRecordingDeps,
  owner: { projectId: ProjectId; threadId: string; turnId: string },
  blockId: TurnBlockId,
  evidence: ResultEvidence,
): Promise<void> {
  try {
    await deps.documentEvidence.resultStored({
      ...owner,
      shown: evidence.shown,
      frontiers: evidenceFrontiers(blockId, evidence),
    });
  } catch (error) {
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "runtime.orchestrator",
      name: "observation_frontier.record_failed",
      correlation: { threadId: owner.threadId, turnId: owner.turnId },
      payload: unknownToEventPayload(error),
    });
  }
}

export class CreditedBlocks {
  #ids: Set<string>;

  constructor(ids: Iterable<string> = []) {
    this.#ids = new Set(ids);
  }

  reset(ids: Iterable<string>): void {
    this.#ids = new Set(ids);
  }

  add(id: string): void {
    this.#ids.add(id);
  }

  ids(): string[] {
    return [...this.#ids];
  }
}

export function shownNamesLookup(
  deps: FrontierRecordingDeps,
  blockIds: () => readonly TurnBlockId[] | Promise<readonly TurnBlockId[]>,
  correlation: { threadId: string; turnId: string },
): () => Promise<Uint8Array[]> {
  const loaded = new Set<TurnBlockId>();
  let rows: RecordedFrontier[] = [];
  return async () => {
    try {
      const ids = await blockIds();
      const carried = new Set(ids);
      rows = rows.filter((row) => carried.has(row.blockId));
      for (const id of loaded) if (!carried.has(id)) loaded.delete(id);
      const fresh = ids.filter((id) => !loaded.has(id));
      if (fresh.length > 0) {
        rows = [
          ...rows,
          ...(await deps.documentEvidence.frontiersIn({ room: TREE_NAMES_ROOM }, fresh)),
        ].sort((a, b) => a.recordedSeq - b.recordedSeq);
        for (const id of fresh) loaded.add(id);
      }
      return rows.map((row) => row.snapshot);
    } catch (error) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "runtime.orchestrator",
        name: "observation_frontier.lookup_failed",
        correlation,
        payload: unknownToEventPayload(error),
      });
      return [];
    }
  };
}

export function frontierLookup(
  deps: FrontierRecordingDeps,
  blockIds: () => readonly TurnBlockId[] | Promise<readonly TurnBlockId[]>,
  correlation: { threadId: string; turnId: string },
): FrontierLookup {
  const many = frontierLookupMany(deps, blockIds, correlation);
  return async (documentId) => (await many([documentId])).get(documentId) ?? null;
}

export function frontierLookupMany(
  deps: FrontierRecordingDeps,
  blockIds: () => readonly TurnBlockId[] | Promise<readonly TurnBlockId[]>,
  correlation: { threadId: string; turnId: string },
): (documentIds: readonly string[]) => Promise<ReadonlyMap<string, DocumentObservation>> {
  return async (documentIds) => {
    const out = new Map<string, DocumentObservation>();
    const unique = [...new Set(documentIds)];
    if (unique.length === 0) return out;
    try {
      const rows = await deps.documentEvidence.frontiersIn(
        { documentIds: unique },
        await blockIds(),
      );
      return groupByDocument(unique, rows);
    } catch (error) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "runtime.orchestrator",
        name: "observation_frontier.lookup_failed",
        correlation,
        payload: unknownToEventPayload(error),
      });
    }
    return out;
  };
}

export function shownLookup(
  deps: FrontierRecordingDeps,
  blockIds: () => readonly TurnBlockId[] | Promise<readonly TurnBlockId[]>,
  blocks: () => readonly Block[],
  correlation: { threadId: string; turnId: string },
): (documentId: string) => Promise<ShownBlock[]> {
  return async (documentId) => {
    try {
      const rows = await deps.documentEvidence.frontiersIn({ documentId }, await blockIds());
      const byId = new Map(blocks().map((block) => [block.id as string, block]));
      return rows.flatMap((row) => shownIn(byId.get(row.blockId), row, documentId));
    } catch (error) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "runtime.orchestrator",
        name: "observation_frontier.lookup_failed",
        correlation,
        payload: unknownToEventPayload(error),
      });
      return [];
    }
  };
}

function groupByDocument(
  uniqueDocumentIds: readonly string[],
  rows: readonly RecordedFrontier[],
): Map<string, DocumentObservation> {
  const out = new Map<string, DocumentObservation>();
  const byDocument = new Map<string, RecordedFrontier[]>();
  for (const row of rows) {
    const room = parseLoroRoomName(row.roomKey);
    if (!room || room.kind === "tree") continue;
    const docId = room.documentId;
    const list = byDocument.get(docId);
    if (list) list.push(row);
    else byDocument.set(docId, [row]);
  }
  for (const docId of uniqueDocumentIds) {
    out.set(docId, documentObservation(byDocument.get(docId) ?? []));
  }
  return out;
}

export type ModelContextScope =
  | {
      runner: "loop";
      turns: readonly Turn[];
      blocks: readonly Block[];
      creditedIds: readonly string[];
    }
  | {
      runner: "claude";
      /** Active conversation-path turns (excluding forgotten and handed-back turns). */
      turns: readonly Turn[];
      /** First turn of the running Claude session, or null/undefined on a cold start. */
      sessionStartTurnId: TurnId | null | undefined;
      /**
       * True on live hosted-Claude MCP calls so pre-deploy tokens without `sessionStartTurnId`
       * degrade to the current turn (last on the path).
       */
      fallbackToCurrentTurn?: boolean;
      blocks: readonly Block[];
    }
  | {
      runner: "claude";
      turns: readonly Turn[];
      sessionStartTurnId: TurnId | null | undefined;
      fallbackToCurrentTurn?: boolean;
      listBlocksByTurnIds: (turnIds: readonly TurnId[]) => Promise<readonly Pick<Block, "id">[]>;
    };

/**
 * The block IDs whose shown folder instructions are in the model's context for this turn:
 * - `loop`: credited blocks since compaction belonging to `compaction` or `loop` turns.
 * - `claude`: blocks on the active conversation path from `sessionStartTurnId` onward (empty on a
 *   cold start).
 */
export async function modelContextBlockIds(scope: ModelContextScope): Promise<string[]> {
  if (scope.runner === "loop") {
    const allowedTurnIds = new Set(
      scope.turns
        .filter(
          (turn) => turn.role === "compaction" || (turn.runnerKind ?? LOOP_RUNNER) === LOOP_RUNNER,
        )
        .map((turn) => turn.id),
    );
    const blockTurnById = new Map(scope.blocks.map((block) => [block.id, block.turnId]));
    return scope.creditedIds.filter((id) => {
      const turnId = blockTurnById.get(id);
      return turnId !== undefined && allowedTurnIds.has(turnId);
    });
  }

  const start = scope.sessionStartTurnId
    ? scope.turns.findIndex((turn) => turn.id === scope.sessionStartTurnId)
    : -1;
  const sessionTurns =
    start >= 0
      ? scope.turns.slice(start)
      : scope.fallbackToCurrentTurn
        ? scope.turns.slice(-1)
        : [];
  if (sessionTurns.length === 0) return [];
  const turnIds = sessionTurns.map((turn) => turn.id as TurnId);
  if ("blocks" in scope) {
    const allowedTurnIds = new Set<string>(turnIds);
    return scope.blocks
      .filter((block) => allowedTurnIds.has(block.turnId))
      .map((block) => block.id);
  }
  return (await scope.listBlocksByTurnIds(turnIds)).map((block) => block.id);
}

const INSTRUCTION_ROOM_PREFIX = "instructions:";

function instructionDocumentIdsFromRows(rows: readonly RecordedFrontier[]): Set<DocumentId> {
  const out = new Set<DocumentId>();
  for (const row of rows) {
    if (row.roomKey.startsWith(INSTRUCTION_ROOM_PREFIX)) {
      out.add(row.roomKey.slice(INSTRUCTION_ROOM_PREFIX.length) as DocumentId);
    }
  }
  return out;
}

export function shownInstructionsLookup(
  deps: FrontierRecordingDeps,
  blockIds: () => readonly string[] | Promise<readonly string[]>,
  correlation: { threadId: string; turnId: string },
): (candidateIds: readonly DocumentId[]) => Promise<ReadonlySet<DocumentId>> {
  return async (candidateIds) => {
    if (candidateIds.length === 0) return new Set();
    try {
      const ids = await blockIds();
      if (ids.length === 0) return new Set();
      const rows = await deps.documentEvidence.frontiersIn(
        { rooms: candidateIds.map(instructionRoomKey) },
        ids,
      );
      return instructionDocumentIdsFromRows(rows);
    } catch (error) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "runtime.orchestrator",
        name: "observation_frontier.lookup_failed",
        correlation,
        payload: unknownToEventPayload(error),
      });
      return new Set();
    }
  };
}

export function createMcpFrontierLookups(
  deps: FrontierRecordingDeps & {
    blocks: Pick<BlockRepository, "listByIds">;
  },
  threadId: ThreadId,
  turnId: TurnId,
): {
  frontiers: FrontierLookups;
  shownNames: () => Promise<Uint8Array[]>;
  shownInstructions: (candidateIds: readonly DocumentId[]) => Promise<ReadonlySet<DocumentId>>;
} {
  const correlation = { threadId, turnId };
  const logFailure = (error: unknown) => {
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "runtime.orchestrator",
      name: "observation_frontier.lookup_failed",
      correlation,
      payload: unknownToEventPayload(error),
    });
  };
  const recordingMany = async (
    documentIds: readonly string[],
  ): Promise<ReadonlyMap<string, DocumentObservation>> => {
    const unique = [...new Set(documentIds)];
    if (unique.length === 0) return new Map();
    try {
      const rows = await deps.documentEvidence.frontiersByThread({ documentIds: unique }, threadId);
      return groupByDocument(unique, rows);
    } catch (error) {
      logFailure(error);
      return new Map();
    }
  };
  const recording: FrontierLookup = async (documentId) => {
    try {
      const rows = await deps.documentEvidence.frontiersByThread({ documentId }, threadId);
      return documentObservation(rows);
    } catch (error) {
      logFailure(error);
      return null;
    }
  };
  const planningShown = async (documentId: string): Promise<readonly ShownBlock[]> => {
    try {
      const rows = await deps.documentEvidence.frontiersByThread({ documentId }, threadId);
      if (rows.length === 0) return [];
      const blockIds = [...new Set(rows.map((row) => row.blockId))];
      const blocks = await deps.blocks.listByIds(blockIds);
      const byId = new Map(blocks.map((block) => [block.id as string, block]));
      return rows.flatMap((row) => shownIn(byId.get(row.blockId), row, documentId));
    } catch (error) {
      logFailure(error);
      return [];
    }
  };
  const shownNames = async (): Promise<Uint8Array[]> => {
    try {
      const rows = await deps.documentEvidence.frontiersByThread(
        { room: TREE_NAMES_ROOM },
        threadId,
      );
      return rows.map((row) => row.snapshot);
    } catch (error) {
      logFailure(error);
      return [];
    }
  };
  const shownInstructions = async (
    candidateIds: readonly DocumentId[],
  ): Promise<ReadonlySet<DocumentId>> => {
    if (candidateIds.length === 0) return new Set();
    try {
      const rows = await deps.documentEvidence.frontiersByThread(
        { rooms: candidateIds.map(instructionRoomKey) },
        threadId,
      );
      return instructionDocumentIdsFromRows(rows);
    } catch (error) {
      logFailure(error);
      return new Set();
    }
  };
  return {
    frontiers: {
      recording,
      recordingMany,
      planning: recording,
      planningShown,
      reply: createReplyMutations(),
    },
    shownNames,
    shownInstructions,
  };
}

function shownIn(
  block: Block | undefined,
  row: RecordedFrontier,
  documentId: string,
): ShownBlock[] {
  const content = block?.content as
    | {
        result?: JsonValue;
        read?: { result?: JsonValue };
        metadata?: { documentRevisions?: readonly DocumentRevisionEvidence[] };
      }
    | undefined;
  if (isGrepResult(content?.result)) {
    const { seen } = documentObservation([row]);
    if (!seen.size) return [];
    const matchingUris = new Set(
      content?.metadata?.documentRevisions?.flatMap((ref) =>
        ref.documentId === documentId ? [ref.uri] : [],
      ),
    );
    const grep = content?.result as unknown as GrepToolResult;
    return grep.files.flatMap(({ uri, matches }) =>
      matchingUris.has(uri)
        ? matches.flatMap(({ blockId, excerpt }) =>
            blockId && seen.has(blockId) ? [{ blockId, body: excerpt }] : [],
          )
        : [],
    );
  }
  const result = [content?.result, content?.read?.result].find(isAgentEditResultEnvelope) as
    | AgentEditResultV1
    | undefined;
  if (!result?.blocks) return [];
  return result.blocks.flatMap((group) =>
    group.extent === "full"
      ? group.items.flatMap(({ blockId, body }) =>
          typeof blockId === "string" ? [{ blockId, body }] : [],
        )
      : [],
  );
}
