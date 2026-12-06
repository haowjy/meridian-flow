import {
  type AgentEditResultV1,
  documentObservation,
  type FrontierLookup,
  isAgentEditResultEnvelope,
  type ShownBlock,
} from "@meridian/agent-edit/integration";
import type { ProjectId, TurnBlockId } from "@meridian/contracts";
import type { DocumentRevisionEvidence } from "@meridian/contracts/protocol";
import type { Block, JsonValue } from "@meridian/contracts/threads";
import {
  type DocumentObservation,
  evidenceFrontiers,
  type ResultEvidence,
  TREE_NAMES_ROOM,
} from "../../../shared/model-evidence.js";
import { type EventSink, emitEvent, unknownToEventPayload } from "../../observability/index.js";
import type { DocumentEvidence, RecordedFrontier } from "../ports/document-evidence.js";

import { type GrepToolResult, isGrepResult } from "../tools/grep-result.js";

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
  return async (documentId) => {
    try {
      return documentObservation(
        await deps.documentEvidence.frontiersIn({ documentId }, await blockIds()),
      );
    } catch (error) {
      emitEvent(deps.eventSink, {
        level: "warn",
        source: "runtime.orchestrator",
        name: "observation_frontier.lookup_failed",
        correlation,
        payload: unknownToEventPayload(error),
      });
      return null;
    }
  };
}

function documentIdOfRoomKey(roomKey: string | undefined): string | null {
  if (!roomKey) return null;
  if (roomKey.startsWith("doc:")) return roomKey.slice(4);
  if (roomKey.startsWith("fork:")) return roomKey.split(":")[2] ?? null;
  return null;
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
      const byDocument = new Map<string, RecordedFrontier[]>();
      for (const row of rows) {
        const docId = documentIdOfRoomKey(row.roomKey);
        if (!docId) continue;
        const list = byDocument.get(docId);
        if (list) list.push(row);
        else byDocument.set(docId, [row]);
      }
      for (const docId of unique) {
        out.set(docId, documentObservation(byDocument.get(docId) ?? []));
      }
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
