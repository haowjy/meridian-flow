import {
  type AgentEditResultV1,
  createReplyMutations,
  documentObservation,
  type FrontierLookup,
  isAgentEditResultEnvelope,
  type ShownBlock,
} from "@meridian/agent-edit/integration";
import type { ProjectId, TurnBlockId } from "@meridian/contracts";
import { type DocumentRevisionEvidence, parseLoroRoomName } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Block, JsonValue } from "@meridian/contracts/threads";
import {
  type DocumentObservation,
  evidenceFrontiers,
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

export function createMcpFrontierLookups(
  deps: FrontierRecordingDeps & {
    blocks: Pick<BlockRepository, "listByIds">;
  },
  threadId: ThreadId,
  turnId: TurnId,
): { frontiers: FrontierLookups; shownNames: () => Promise<Uint8Array[]> } {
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
  return {
    frontiers: {
      recording,
      recordingMany,
      planning: recording,
      planningShown,
      reply: createReplyMutations(),
    },
    shownNames,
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
