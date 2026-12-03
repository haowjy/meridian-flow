import type { PromptBakeId, ThreadId, TurnId } from "@meridian/contracts/runtime";
import type {
  BlockUpsertedRow,
  JsonValue,
  ModelResponseReceivedRow,
  OrchestratorEvent,
  PromptBake,
  Thread,
  Turn,
} from "@meridian/contracts/threads";
import {
  bakeInEffect,
  hashPromptBakeContent,
  type PromptBakeContent,
  promptEpochMetadata,
  type ThreadRepositories,
} from "../../threads/index.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { type PersistenceDeps, persistAndAppendEvents } from "./persistence.js";

type ComposePromptBake = Omit<PromptBakeContent, "contentHash">;

export interface BoundaryCompletion {
  blocks: BlockUpsertedRow[];
  compactionModel?: string;
  metadata?: JsonValue | null;
  modelResponses?: ModelResponseReceivedRow[];
  events?: (bakeId: PromptBakeId) => OrchestratorEvent[];
  afterEvents?: () => Promise<void>;
}

export type BeginPromptEpochInput = {
  threadId: ThreadId;
  bake: { compose: ComposePromptBake };
  boundaryTurnId: TurnId;
  completion: BoundaryCompletion;
};

type BeginPromptEpochDeps = Omit<PersistenceDeps, "repos"> & {
  repos: PersistenceDeps["repos"] & Pick<ThreadRepositories, "promptBakes">;
};

export async function beginPromptEpoch(
  deps: BeginPromptEpochDeps,
  input: BeginPromptEpochInput,
): Promise<{ bakeId: PromptBakeId }> {
  const persist = async () => {
    const thread = await lockThread(deps, input.threadId);

    const boundary = await deps.repos.turns.findById(input.boundaryTurnId);
    if (!boundary || boundary.threadId !== input.threadId)
      throw new Error(`Boundary turn is not in thread ${input.threadId}`);
    if (boundary.status !== "pending")
      throw new Error(`Boundary turn ${input.boundaryTurnId} is not pending`);
    if (boundary.promptBakeId != null)
      throw new Error(`Boundary turn ${input.boundaryTurnId} already has a prompt bake`);

    const bake = (await resolveBake(deps, thread, input.bake.compose)).bake;
    const completionMetadata =
      input.completion.metadata === undefined ? boundary.metadata : input.completion.metadata;
    const completedTurn: Turn = {
      ...boundary,
      status: "complete",
      finishReason: "end_turn",
      completedAt: new Date().toISOString(),
      error: null,
      promptBakeId: bake.id,
      compactionModel: input.completion.compactionModel ?? null,
      metadata: promptEpochMetadata(completionMetadata),
    };
    const events: OrchestratorEvent[] = [
      ...input.completion.blocks.map(
        (block): OrchestratorEvent => ({ type: "block.upserted", block }),
      ),
      { type: "turn.completed", turn: completedTurn },
      ...(input.completion.modelResponses ?? []).map(
        (response): OrchestratorEvent => ({ type: "model.response_received", response }),
      ),
      ...(input.completion.events?.(bake.id) ?? []),
    ];
    return { result: { bakeId: bake.id }, events };
  };
  const { result } = await persistAndAppendEvents(deps, input.threadId, persist, {
    afterEvents: input.completion.afterEvents,
  });
  return result;
}

type RebakeThreadDeps = BeginPromptEpochDeps &
  Pick<OrchestratorDeps, "afterCommit" | "connections">;

interface RebakeThreadInput {
  threadId: ThreadId;
  reason: "tool_surface" | "swap";
  bakeContent: PromptBakeContent;
  boundaryTurn: Turn;
}

export async function rebakeThread(
  deps: RebakeThreadDeps,
  input: RebakeThreadInput,
): Promise<{ bakeId: PromptBakeId }> {
  const { threadId, reason, bakeContent, boundaryTurn } = input;
  const { result } = await persistAndAppendEvents(deps, threadId, async () => {
    const thread = await lockThread(deps, threadId);
    const { bake, changed } = await resolveBake(deps, thread, bakeContent);
    const result = { bakeId: bake.id };
    if (!changed) return { result, events: [] };

    const prevTurnId = (thread.activeLeafTurnId ??
      (thread.originType === "fork" ? thread.originTurnId : null)) as TurnId | null;
    const boundary = requirePreparedBoundary(boundaryTurn, threadId, prevTurnId);
    const turn: Turn = {
      ...boundary,
      status: "complete",
      metadata: promptEpochMetadata(boundary.metadata, reason),
      promptBakeId: bake.id,
    };
    deps.afterCommit(() => deps.connections?.saved(thread, bakeContent.bakedConnections));
    return { result, events: [{ type: "turn.created", turn }] };
  });
  return result;
}

function requirePreparedBoundary(
  boundary: Turn,
  threadId: ThreadId,
  prevTurnId: TurnId | null,
): Turn {
  if (
    boundary.threadId !== threadId ||
    boundary.prevTurnId !== prevTurnId ||
    boundary.role !== "system" ||
    boundary.origin !== "system" ||
    boundary.status !== "pending" ||
    boundary.promptBakeId ||
    boundary.blocks.length
  )
    throw new Error(`Invalid prepared prompt boundary for thread ${threadId}`);
  return boundary;
}

async function lockThread(deps: BeginPromptEpochDeps, threadId: ThreadId): Promise<Thread> {
  const thread = await deps.repos.threads.lockByIdIncludingDeleted(threadId);
  if (!thread || thread.deletedAt) throw new Error(`Thread not found: ${threadId}`);
  return thread;
}

async function resolveBake(
  deps: BeginPromptEpochDeps,
  thread: Thread,
  content: ComposePromptBake,
): Promise<{ bake: PromptBake; changed: boolean }> {
  const contentHash = hashPromptBakeContent(content);
  const current = await bakeInEffect(deps.repos, thread);
  if (current?.contentHash === contentHash) return { bake: current, changed: false };
  const bake = await deps.repos.promptBakes.create({
    ownerThreadId: thread.id as ThreadId,
    ...content,
    contentHash,
  });
  return { bake, changed: true };
}
