import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import {
  isClosingRow,
  type ModelResponse,
  type OrchestratorEvent,
  type Turn,
} from "@meridian/contracts/threads";
import {
  type LiveEventWriter,
  projectReadModelEvent,
  type ThreadRepositories,
} from "../../threads/index.js";
import { localBlockFromEvent } from "./block-helpers.js";
import { detectFailures, recordEnded } from "./lifecycle/failure-detection.js";
import {
  appendedTurns,
  decideForgetting,
  type ForgettingDecision,
  loadForgettingFacts,
} from "./lifecycle/forget-failed-attempt.js";

export type PersistenceDeps = {
  repos: Pick<
    ThreadRepositories,
    | "blocks"
    | "mediaInclusions"
    | "modelResponses"
    | "runTurnStartTransition"
    | "threads"
    | "transaction"
    | "turns"
  >;
  eventWriter: LiveEventWriter;
  savepoint?: <T>(operation: () => Promise<T>) => Promise<T>;
};

export type PersistOperationResult<T> = {
  result: T;
  events: OrchestratorEvent[];
  afterProject?: (modelResponses: readonly ModelResponse[]) => OrchestratorEvent[];
};

export async function persistAndAppendEvents<T>(
  deps: PersistenceDeps,
  threadId: ThreadId,
  operation: () => Promise<PersistOperationResult<T>>,
  options?: { afterEvents?: (result: T) => Promise<void> },
): Promise<{ result: T; events: OrchestratorEvent[]; createdTurns: Turn[] }> {
  return deps.repos.transaction(() => projectAndAppendEvents(deps, threadId, operation, options));
}

export async function persistAndAppendTurnStartEvents<T>(
  deps: PersistenceDeps,
  threadId: ThreadId,
  expectedActiveLeafTurnId: TurnId | null,
  forgettingLeafTurnId: TurnId | null,
  operation: () => Promise<{ result: T; events: OrchestratorEvent[] }>,
  options?: {
    afterEvents?: (result: T) => Promise<void>;
    expectedForgetting?: ForgettingDecision;
  },
): Promise<{ result: T; events: OrchestratorEvent[]; createdTurns: Turn[] }> {
  const forgetting = async () => {
    const persisted = await operation();
    const created = persisted.events.flatMap((event) =>
      event.type === "turn.created" ? [event.turn] : [],
    );
    const appended = appendedTurns(created);
    if (!appended.closes) {
      if (options?.expectedForgetting && options.expectedForgetting.forget.length > 0)
        throw new ForgettingMismatchError(threadId);
      return persisted;
    }
    const decision = decideForgetting(
      await loadForgettingFacts(deps.repos, threadId, forgettingLeafTurnId),
      appended,
    );
    if (options?.expectedForgetting && !sameForgotten(options.expectedForgetting, decision))
      throw new ForgettingMismatchError(threadId);
    const first = persisted.events.findIndex(
      (event) => event.type === "turn.created" && isClosingRow(event.turn),
    );
    const closing = persisted.events[first];
    if (closing?.type === "turn.created")
      for (const { turnId, end } of decision.ends)
        await recordEnded(deps, [turnId], end, closing.turn.id);
    if (decision.forget.length === 0 || decision.reason === null) return persisted;
    if (closing?.type !== "turn.created") return persisted;
    const events = [...persisted.events];
    events.splice(first + 1, 0, {
      type: "turns.forgotten",
      turnIds: [...decision.forget],
      byTurnId: closing.turn.id,
      reason: decision.reason,
    });
    return { ...persisted, events };
  };
  return deps.repos.runTurnStartTransition(threadId, expectedActiveLeafTurnId, () =>
    projectAndAppendEvents(deps, threadId, forgetting, options),
  );
}

export class ForgettingMismatchError extends Error {
  constructor(readonly threadId: ThreadId) {
    super(`The forgetting decided at run start differs from the commit's: ${threadId}`);
    this.name = "ForgettingMismatchError";
  }
}

function sameForgotten(left: ForgettingDecision, right: ForgettingDecision): boolean {
  const a = [...left.forget].sort();
  const b = [...right.forget].sort();
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

// Clients learn of a non-assistant turn from its turn.created alone: the stream carries no text
// block of a turn outside the running reply, so the turn carries the blocks committed with it.
function withCreatedBlocks(events: OrchestratorEvent[]): OrchestratorEvent[] {
  return events.map((event) => {
    if (event.type !== "turn.created" || event.turn.role === "assistant") return event;
    if (event.turn.blocks.length > 0) return event;
    const blocks = events.flatMap((candidate) =>
      candidate.type === "block.upserted" && candidate.block.turnId === event.turn.id
        ? [localBlockFromEvent(candidate.block)]
        : [],
    );
    return blocks.length > 0 ? { ...event, turn: { ...event.turn, blocks } } : event;
  });
}

async function projectAndAppendEvents<T>(
  deps: PersistenceDeps,
  threadId: ThreadId,
  operation: () => Promise<PersistOperationResult<T>>,
  options?: { afterEvents?: (result: T) => Promise<void> },
): Promise<{ result: T; events: OrchestratorEvent[]; createdTurns: Turn[] }> {
  const persisted = await operation();
  const createdTurns: Turn[] = [];
  const createdResponses: ModelResponse[] = [];
  for (const event of persisted.events) {
    const projected = await projectReadModelEvent(deps.repos, event);
    if (event.type === "turn.created" && projected?.kind === "turn") {
      event.turn.position = projected.turn.position;
      if (event.turn.role !== "assistant") {
        const parentId = (event.turn.prevTurnId ?? null) as TurnId | null;
        const siblings = await deps.repos.turns.listSiblingIdsByParents(threadId, [parentId]);
        event.turn.siblingIds = siblings.get(parentId) ?? [event.turn.id];
      }
      createdTurns.push(projected.turn);
    } else if (event.type === "model.response_received" && projected?.kind === "model_response") {
      createdResponses.push(projected.response);
    }
  }
  const trailing = persisted.afterProject?.(createdResponses) ?? [];
  const events = trailing.length > 0 ? [...persisted.events, ...trailing] : persisted.events;
  if (events.length > 0) {
    await deps.eventWriter.appendEvents(threadId, withCreatedBlocks(events));
  }
  for (const event of events) {
    await detectFailures(deps, threadId, event);
  }
  await options?.afterEvents?.(persisted.result);
  return { result: persisted.result, events, createdTurns };
}
