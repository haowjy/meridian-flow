import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Block, Thread, Turn } from "@meridian/contracts/threads";
import type { BlockRepository, ThreadRepository, TurnRepository } from "../ports/index.js";
import {
  loadActiveLineage,
  ThreadConversationContextError,
  type ThreadConversationContextErrorCode,
} from "./active-lineage.js";

export { ThreadConversationContextError, type ThreadConversationContextErrorCode };

export interface ThreadConversationContextDeps {
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  turns: TurnRepository;
  blocks: Pick<BlockRepository, "listByTurnIds"> & Partial<Pick<BlockRepository, "listByThread">>;
}

export interface ThreadConversationContext {
  turns: Turn[];
  blocks: Block[];
  inherited: { turns: Turn[]; blocks: Block[] };
  local: { raw: Turn[]; turns: Turn[]; blocks: Block[] };
}

export async function loadThreadConversationContext(
  deps: ThreadConversationContextDeps,
  thread: Thread,
  throughTurnId?: TurnId,
): Promise<ThreadConversationContext> {
  const lineage = await loadActiveLineage(
    { threads: deps.threads, turns: deps.turns },
    thread,
    throughTurnId,
  );
  const inheritedTurns = lineage.inherited.conversation;
  const localTurns = lineage.local.conversation;
  const allTurns = lineage.conversationPath;
  const allTurnIds = allTurns.map((turn) => turn.id as TurnId);
  const allBlocks = allTurnIds.length === 0 ? [] : await deps.blocks.listByTurnIds(allTurnIds);
  const turnOrder = new Map(allTurns.map((turn, index) => [turn.id as string, index]));
  allBlocks.sort(
    (left, right) =>
      (turnOrder.get(left.turnId) ?? 0) - (turnOrder.get(right.turnId) ?? 0) ||
      left.sequence - right.sequence,
  );
  const inheritedIds = new Set(inheritedTurns.map((turn) => turn.id));
  const localIds = new Set(localTurns.map((turn) => turn.id));
  const inheritedBlocks = allBlocks.filter((block) => inheritedIds.has(block.turnId));
  const localBlocks = allBlocks.filter((block) => localIds.has(block.turnId));
  return {
    turns: allTurns,
    blocks: [...inheritedBlocks, ...localBlocks],
    inherited: { turns: inheritedTurns, blocks: inheritedBlocks },
    local: { raw: lineage.local.raw, turns: localTurns, blocks: localBlocks },
  };
}

export async function loadThreadConversationTurns(
  deps: Omit<ThreadConversationContextDeps, "blocks">,
  thread: Thread,
  throughTurnId?: TurnId,
): Promise<Turn[]> {
  const lineage = await loadActiveLineage(
    { threads: deps.threads, turns: deps.turns },
    thread,
    throughTurnId,
  );
  return lineage.conversationPath;
}

export async function hasCompletedReplyInLineage(
  repos: { threads: ThreadRepository; turns: TurnRepository },
  threadId: ThreadId,
): Promise<boolean> {
  const thread = await repos.threads.findByIdIncludingDeleted(threadId);
  if (!thread) return false;
  try {
    const lineage = await loadActiveLineage(repos, thread);
    return lineage.conversationPath.some(
      (turn) => turn.role === "assistant" && turn.status === "complete",
    );
  } catch (error) {
    if (error instanceof ThreadConversationContextError) return false;
    throw error;
  }
}
