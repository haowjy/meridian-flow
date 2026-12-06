import type {
  Block,
  JsonValue,
  ModelResponse,
  ThreadSnapshotResponse,
  Turn,
} from "@meridian/contracts/protocol";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import { threadAsk } from "./domain/ask.js";
import { readThreadActivity } from "./domain/thread-activity.js";
import type {
  BlockRepository,
  ModelResponseRepository,
  ThreadRepositories,
  ThreadRepository,
  ThreadRunStateReader,
  ThreadStatusReader,
  TurnRepository,
} from "./ports/index.js";
import { turnGraph } from "./ports/turn-graph.js";
import type { ThreadEventHub } from "./thread-event-hub.js";

export interface ThreadSnapshotRepositories extends Pick<ThreadRepositories, "readSnapshot"> {
  asks: ThreadRepositories["asks"];
  chatStates: ThreadRepositories["chatStates"];
  threads: ThreadRepository;
  turns: TurnRepository;
  blocks: BlockRepository;
  modelResponses: ModelResponseRepository;
  executionReports: ThreadRepositories["executionReports"];
}

function isObjectContent(content: JsonValue): content is Record<string, JsonValue> {
  return typeof content === "object" && content !== null && !Array.isArray(content);
}

export function toClientSafeBlock(block: Block): Block {
  if (block.blockType !== "reasoning" && block.blockType !== "thinking") {
    return block;
  }

  if (!isObjectContent(block.content) || !("providerOptions" in block.content)) {
    return block;
  }

  const { providerOptions: _providerOptions, ...content } = block.content;
  return {
    ...block,
    content,
  };
}

function groupBy<T, K>(items: T[], keyFor: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyFor(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function sumThreadUsage(
  responses: readonly ModelResponse[],
): ThreadSnapshotResponse["threadUsage"] {
  let inputTokens = 0;
  let cacheReportedInputTokens = 0;
  let cacheReportedCalls = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let cacheResets = 0;
  for (const response of responses) {
    inputTokens += response.inputTokens ?? 0;
    if (response.cacheReadTokens !== null && response.cacheReadTokens !== undefined) {
      cacheReportedInputTokens += response.inputTokens ?? 0;
      cacheReportedCalls += 1;
      cacheReadTokens += response.cacheReadTokens;
    }
    cacheWriteTokens += response.cacheWriteTokens ?? 0;
    outputTokens += response.outputTokens ?? 0;
    if (response.cacheReset) cacheResets += 1;
  }
  return {
    inputTokens,
    cacheReadTokens,
    cacheReportedInputTokens,
    cacheReportedCalls,
    cacheWriteTokens,
    outputTokens,
    cacheResets,
  };
}

function hasOpenAskOnActiveLineage(
  turns: readonly { id: string; prevTurnId?: string | null; role: string; status: string }[],
  activeLeafTurnId: string | null,
): boolean {
  if (!activeLeafTurnId) return false;
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  let currentId: string | null = activeLeafTurnId;
  let depth = 0;
  while (currentId && depth < 10_000) {
    const turn = byId.get(currentId);
    if (!turn) return false;
    if (turn.role === "assistant") return turn.status === "awaiting_answer";
    currentId = turn.prevTurnId ?? null;
    depth += 1;
  }
  return false;
}

function latestMeteredResponse(
  turns: readonly { id: string; role: string; position: number }[],
  responses: readonly ModelResponse[],
): { model: string; provider: string; startedAtMs: number } | null {
  const assistantPositions = new Map<string, number>();
  for (const turn of turns) {
    if (turn.role === "assistant") assistantPositions.set(turn.id, turn.position);
  }
  let best: {
    position: number;
    sequence: number;
    model: string;
    provider: string;
    startedAtMs: number;
  } | null = null;
  for (const response of responses) {
    const position = assistantPositions.get(response.turnId);
    if (position === undefined) continue;
    if ((response.inputTokens ?? 0) <= 0 && (response.outputTokens ?? 0) <= 0) continue;
    if (
      best &&
      (position < best.position ||
        (position === best.position && response.sequence <= best.sequence))
    ) {
      continue;
    }
    if (!response.requestStartedAt) {
      best = {
        position,
        sequence: response.sequence,
        model: response.model,
        provider: response.provider,
        startedAtMs: Number.NaN,
      };
      continue;
    }
    best = {
      position,
      sequence: response.sequence,
      model: response.model,
      provider: response.provider,
      startedAtMs: new Date(response.requestStartedAt).getTime(),
    };
  }
  if (!best || !Number.isFinite(best.startedAtMs)) return null;
  return { model: best.model, provider: best.provider, startedAtMs: best.startedAtMs };
}

export async function buildThreadSnapshot(
  repos: ThreadSnapshotRepositories,
  hub: Pick<ThreadEventHub, "headSeq" | "readModelProjectionWatermark">,
  statusReader: ThreadStatusReader & ThreadRunStateReader,
  threadId: ThreadId,
  knownThread?: Thread,
): Promise<ThreadSnapshotResponse> {
  return repos.readSnapshot(async () => {
    const thread = knownThread ?? (await repos.threads.findById(threadId));
    if (!thread) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    const ancestors: NonNullable<ThreadSnapshotResponse["ancestors"]> = [];
    let parentThread = thread.parentThreadId
      ? await repos.threads.findById(thread.parentThreadId as ThreadId)
      : null;
    while (parentThread) {
      ancestors.unshift({
        id: parentThread.id,
        title: parentThread.title,
        agentName: parentThread.agentName ?? null,
      });
      parentThread = parentThread.parentThreadId
        ? await repos.threads.findById(parentThread.parentThreadId as ThreadId)
        : null;
    }

    const [
      headSeq,
      graph,
      handedBack,
      deliveries,
      blocks,
      responses,
      projectionWatermark,
      activity,
      runState,
      status,
    ] = await Promise.all([
      hub.headSeq(threadId),
      turnGraph(repos.turns).listByThread(threadId),
      repos.turns.listHandedBackIds(threadId),
      repos.turns.listMessageDeliveries(threadId),
      repos.blocks.listByThread(threadId),
      repos.modelResponses.listByThread(threadId),
      hub.readModelProjectionWatermark(threadId),
      readThreadActivity(
        { threads: repos.threads, statusReader, executionReports: repos.executionReports },
        threadId,
      ),
      statusReader.readRunState(threadId),
      statusReader.read(threadId),
    ]);
    // Expose handedBackIds if a snapshot hides turns any other way; absence means hand-back to messageFate
    const turns = graph.filter((turn) => !handedBack.has(turn.id));
    const blocksByTurn = groupBy(blocks.map(toClientSafeBlock), (block) => block.turnId);
    const responsesByTurn = groupBy(responses, (response) => response.turnId);
    const siblings = groupBy(turns, (turn) => turn.prevTurnId);
    const siblingIds = new Map(
      [...siblings].map(([parent, children]) => [parent, children.map((turn) => turn.id)]),
    );
    const threadTurns = turns.map(
      (turn): Turn => ({
        ...turn,
        blocks: blocksByTurn.get(turn.id) ?? [],
        responses: responsesByTurn.get(turn.id) ?? [],
        siblingIds: siblingIds.get(turn.prevTurnId) as string[],
        delivery: turn.role === "user" ? (deliveries.get(turn.id) ?? null) : null,
      }),
    );

    const threadUsage = sumThreadUsage(responses);
    const nextSeq = (headSeq + 1n).toString();
    const resumeAfterSeq = projectionWatermark.toString();
    const [threadAsks, chatState] = await Promise.all([
      repos.asks.listByTurnIds(threadTurns.map((turn) => turn.id)),
      repos.chatStates.readForSnapshot({
        threadId,
        kind: thread.kind,
        hasLease: status.kind === "awake",
        hasQueuedWork: runState.items.length > 0,
        hasRunningSubagent: activity.children.some((child) => child.spawnStatus === "running"),
        hasOpenAsk: hasOpenAskOnActiveLineage(graph, thread.activeLeafTurnId),
        latestResponse: latestMeteredResponse(graph, responses),
      }),
    ]);

    return {
      threadId,
      thread,
      threadUsage,
      ancestors,
      turns: threadTurns,
      asks: threadAsks.filter((ask) => ask.status !== "pending").map(threadAsk),
      liveState: {
        threadId,
        status,
        activity,
        runState,
        resumeAfterSeq,
      },
      chatState,
      nextSeq,
    };
  });
}
