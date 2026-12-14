import type { Block, JsonValue, ThreadSnapshotResponse, Turn } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { forgottenIdsOnPath, walkLocalAncestors } from "./domain/active-lineage.js";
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

export async function buildThreadSnapshot(
  repos: ThreadSnapshotRepositories,
  hub: Pick<ThreadEventHub, "headSeq" | "readModelProjectionWatermark">,
  statusReader: ThreadStatusReader & ThreadRunStateReader,
  threadId: ThreadId,
): Promise<ThreadSnapshotResponse> {
  return repos.readSnapshot(async () => {
    const thread = await repos.threads.findById(threadId);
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
      projectionWatermark,
      activity,
      runState,
      threadUsage,
      status,
      chatState,
    ] = await Promise.all([
      hub.headSeq(threadId),
      turnGraph(repos.turns).listByThread(threadId),
      repos.turns.listHandedBackIds(threadId),
      repos.turns.listMessageDeliveries(threadId),
      hub.readModelProjectionWatermark(threadId),
      readThreadActivity(
        { threads: repos.threads, statusReader, executionReports: repos.executionReports },
        threadId,
      ),
      statusReader.readRunState(threadId),
      repos.modelResponses.sumUsageByThread(threadId),
      statusReader.read(threadId),
      repos.chatStates.read(threadId),
    ]);
    // Expose handedBackIds if a snapshot hides turns any other way; absence means hand-back to messageFate
    const nonHandedBack = graph.filter((turn) => !handedBack.has(turn.id));
    const siblings = groupBy(nonHandedBack, (turn) => turn.prevTurnId);
    const siblingIds = new Map(
      [...siblings].map(([parent, children]) => [parent, children.map((turn) => turn.id)]),
    );
    const byId = new Map(graph.map((turn) => [turn.id as string, turn]));
    const activeTurns = walkLocalAncestors(byId, thread.activeLeafTurnId ?? null).filter(
      (turn) => !handedBack.has(turn.id),
    );
    const activeTurnIds = activeTurns.map((turn) => turn.id as TurnId);
    const activeTurnIdSet = new Set<string>(activeTurnIds);
    const forgottenIds = forgottenIdsOnPath(activeTurns);
    const [blocks, responses, threadAsks] =
      activeTurnIds.length === 0
        ? [[], [], []]
        : await Promise.all([
            repos.blocks.listByTurnIds(activeTurnIds),
            repos.modelResponses.listByTurnIds(activeTurnIds),
            repos.asks.listByTurnIds(activeTurnIds),
          ]);
    const blocksByTurn = groupBy(blocks.map(toClientSafeBlock), (block) => block.turnId);
    const responsesByTurn = groupBy(responses, (response) => response.turnId);
    const threadTurns = activeTurns.map((turn): Turn => {
      const rawDelivery = turn.role === "user" ? (deliveries.get(turn.id) ?? null) : null;
      const delivery = rawDelivery
        ? {
            byTurnId:
              rawDelivery.byTurnId && activeTurnIdSet.has(rawDelivery.byTurnId)
                ? rawDelivery.byTurnId
                : null,
          }
        : null;
      return {
        ...turn,
        forgottenBy: forgottenIds.has(turn.id) ? turn.forgottenBy : null,
        blocks: blocksByTurn.get(turn.id) ?? [],
        responses: responsesByTurn.get(turn.id) ?? [],
        siblingIds: siblingIds.get(turn.prevTurnId) ?? [turn.id],
        delivery,
      };
    });

    const nextSeq = (headSeq + 1n).toString();
    const resumeAfterSeq = projectionWatermark.toString();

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
