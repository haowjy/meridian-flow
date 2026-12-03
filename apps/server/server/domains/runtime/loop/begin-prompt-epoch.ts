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
  nextTurnPosition,
  type PromptBakeContent,
  promptEpochMetadata,
  type ThreadRepositories,
} from "../../threads/index.js";
import { resolveAgentThreadTurnContext } from "../tools/agent-thread-context.js";
import { createLocalTurn } from "./local-turn.js";
import type { OrchestratorDeps } from "./orchestrator.js";
import { type PersistenceDeps, persistAndAppendEvents } from "./persistence.js";
import {
  type AssembleNextTurnContextInput,
  composeLivePromptBake,
} from "./turn-context-assembly.js";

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

export type RebakeThreadDeps = BeginPromptEpochDeps &
  Pick<OrchestratorDeps, "afterCommit"> &
  Pick<
    AssembleNextTurnContextInput,
    "agentCatalog" | "agentRevisions" | "connections" | "toolRegistry" | "workContext"
  >;

export interface RebakeThreadInput {
  threadId: ThreadId;
  reason: "tool_surface" | "swap";
  prepared?: { bakeContent: PromptBakeContent; boundaryTurn?: Turn };
}

// Standalone calls append to the active leaf. A reservation can precompute the boundary
// to link the next turn to it, then commit both under the same thread lock.
export async function rebakeThread(
  deps: RebakeThreadDeps,
  input: RebakeThreadInput,
): Promise<{ bakeId: PromptBakeId }> {
  const { threadId, reason, prepared } = input;
  const { result } = await persistAndAppendEvents(deps, threadId, async () => {
    const thread = await lockThread(deps, threadId);
    const bakeContent = prepared?.bakeContent ?? (await composeRebake(deps, thread));
    const preparedBoundary = prepared?.boundaryTurn;
    const saved = () =>
      deps.afterCommit(() => deps.connections?.saved(thread, bakeContent.bakedConnections));
    if (!thread.initialPromptBakeId) {
      if (preparedBoundary) throw new Error("An initial bake does not take a boundary turn");
      const { bake } = await deps.repos.threads.bakeInitialPrompt(threadId, bakeContent);
      saved();
      return { result: { bakeId: bake.id }, events: [] };
    }

    const { bake, changed } = await resolveBake(deps, thread, bakeContent);
    const result = { bakeId: bake.id };
    if (!changed) return { result, events: [] };

    const prevTurnId = (thread.activeLeafTurnId ??
      (thread.originType === "fork" ? thread.originTurnId : null)) as TurnId | null;
    const boundary = preparedBoundary
      ? requirePreparedBoundary(preparedBoundary, threadId, prevTurnId)
      : createLocalTurn({
          threadId,
          prevTurnId,
          position: nextTurnPosition(
            prevTurnId ? await deps.repos.turns.findById(prevTurnId) : null,
          ),
          role: "system",
          origin: "system",
          status: "pending",
        });
    const turn: Turn = {
      ...boundary,
      status: "complete",
      metadata: promptEpochMetadata(boundary.metadata, reason),
      promptBakeId: bake.id,
    };
    saved();
    return { result, events: [{ type: "turn.created", turn }] };
  });
  return result;
}

async function composeRebake(deps: RebakeThreadDeps, thread: Thread): Promise<PromptBakeContent> {
  const context = {
    ...deps,
    thread,
    threads: deps.repos.threads,
    baseTools: deps.toolRegistry.getDefinitions(),
  };
  const agentContext = await resolveAgentThreadTurnContext(context);
  return (await composeLivePromptBake(context, agentContext)).bakeContent;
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
