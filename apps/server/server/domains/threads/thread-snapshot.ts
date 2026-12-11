import type {
  Block,
  JsonValue,
  ModelResponse,
  ThreadSnapshotResponse,
  Turn,
} from "@meridian/contracts/protocol";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import { type EventSink, emitEvent, unknownToEventPayload } from "../observability/index.js";
import { threadAsk } from "./domain/ask.js";
import { readThreadActivity } from "./domain/thread-activity.js";
import {
  encodeHistoryBeforeCursor,
  readTranscriptPage,
  resolveTranscriptSpans,
} from "./domain/transcript-page.js";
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

const GREP_PREVIEW_CAP = 4;
const LISTING_PREVIEW_CAP = 8;
const READ_RESULT_SCHEMA = "meridian.agent-edit.v1";

function hasReadDocumentBodies(blocks: JsonValue): boolean {
  if (!Array.isArray(blocks)) return false;
  for (const group of blocks) {
    if (!isObjectContent(group) || group.relation !== "document" || !Array.isArray(group.items))
      continue;
    for (const item of group.items) {
      if (isObjectContent(item) && typeof item.body === "string" && item.body.length > 0) {
        return true;
      }
    }
  }
  return false;
}

function trimToolResultValue(result: JsonValue, toolName: string | undefined): JsonValue {
  if (!isObjectContent(result)) return result;

  // Read tool result (`meridian.agent-edit.v1`): elide full document bodies; the row title uses
  // `file` / `status` / `path` and clicking expand fetches the single block on demand.
  if (result.schema === READ_RESULT_SCHEMA && Array.isArray(result.blocks)) {
    const { blocks, ...rest } = result;
    return hasReadDocumentBodies(blocks) ? { ...rest, blocksElided: true } : rest;
  }

  // Other tools share field names (bash results carry `files` too), so trim by the call's tool.
  // Grep tool result: UI caps at 4 files (`GREP_CAP = 4`); preserve totalFiles and totalMatches.
  if (
    toolName === "grep" &&
    Array.isArray(result.files) &&
    result.files.length > GREP_PREVIEW_CAP
  ) {
    const totalFiles = Math.max(
      typeof result.totalFiles === "number" ? result.totalFiles : 0,
      result.files.length,
    );
    let totalMatches = 0;
    let allCounted = true;
    for (const entry of result.files) {
      if (!isObjectContent(entry) || typeof entry.matchCount !== "number") {
        allCounted = false;
        break;
      }
      totalMatches += entry.matchCount;
    }
    return {
      ...result,
      files: result.files.slice(0, GREP_PREVIEW_CAP),
      totalFiles,
      ...(allCounted ? { totalMatches } : {}),
    };
  }

  // Directory listing (`ls`): UI caps at 8 entries (`LISTING_CAP = 8`); preserve totalEntries.
  if (
    toolName === "ls" &&
    Array.isArray(result.entries) &&
    result.entries.length > LISTING_PREVIEW_CAP
  ) {
    const totalEntries = Math.max(
      typeof result.totalEntries === "number" ? result.totalEntries : 0,
      result.entries.length,
    );
    return {
      ...result,
      entries: result.entries.slice(0, LISTING_PREVIEW_CAP),
      totalEntries,
    };
  }

  return result;
}

function toolNamesByCallId(blocks: readonly Block[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const block of blocks) {
    if (block.blockType !== "tool_use" || !isObjectContent(block.content)) continue;
    const { toolCallId, toolName } = block.content;
    if (typeof toolCallId === "string" && typeof toolName === "string")
      names.set(toolCallId, toolName);
  }
  return names;
}

/** Each tool result's call must be among `blocks` for its preview to be trimmed. */
export function toClientSafeBlocks(blocks: readonly Block[]): Block[] {
  const toolNames = toolNamesByCallId(blocks);
  return blocks.map((block) => toClientSafeBlock(block, { toolNames }));
}

export function toClientSafeBlock(
  block: Block,
  options?: { full?: boolean; toolNames?: ReadonlyMap<string, string> },
): Block {
  if (block.blockType === "reasoning" || block.blockType === "thinking") {
    if (!isObjectContent(block.content) || !("providerOptions" in block.content)) {
      return block;
    }
    const { providerOptions: _providerOptions, ...content } = block.content;
    return { ...block, content };
  }

  if (block.blockType === "tool_result" && isObjectContent(block.content)) {
    // Model-facing `content.content` (`ToolContentPart[]`) is never read by any client surface.
    const { content: _modelParts, ...withoutModelParts } = block.content;
    const nextContent =
      !options?.full && "result" in withoutModelParts && withoutModelParts.result !== undefined
        ? {
            ...withoutModelParts,
            result: trimToolResultValue(
              withoutModelParts.result,
              typeof withoutModelParts.toolCallId === "string"
                ? options?.toolNames?.get(withoutModelParts.toolCallId)
                : undefined,
            ),
          }
        : withoutModelParts;
    return {
      ...block,
      ...(options?.full ? {} : { textContent: null }),
      content: nextContent,
    };
  }

  return block;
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
  options?: { limit?: number; eventSink?: EventSink },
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

    const turnLimit = options?.limit;
    const [
      headSeq,
      graph,
      handedBack,
      deliveries,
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
    const hasOlderLocal = turnLimit !== undefined && turns.length > turnLimit;
    const windowTurns = hasOlderLocal ? turns.slice(-turnLimit) : turns;
    const windowTurnIds = windowTurns.map((turn) => turn.id);
    const blocks =
      turnLimit !== undefined
        ? await repos.blocks.listByTurnIds(windowTurnIds)
        : await repos.blocks.listByThread(threadId);
    const blocksByTurn = groupBy(toClientSafeBlocks(blocks), (block) => block.turnId);
    const responsesByTurn = groupBy(responses, (response) => response.turnId);
    const siblings = groupBy(turns, (turn) => turn.prevTurnId);
    const siblingIds = new Map(
      [...siblings].map(([parent, children]) => [parent, children.map((turn) => turn.id)]),
    );
    const threadTurns = windowTurns.map(
      (turn): Turn => ({
        ...turn,
        blocks: blocksByTurn.get(turn.id) ?? [],
        responses: responsesByTurn.get(turn.id) ?? [],
        siblingIds: siblingIds.get(turn.prevTurnId) as string[],
        delivery: turn.role === "user" ? (deliveries.get(turn.id) ?? null) : null,
      }),
    );

    let hasOlderTurns: boolean | undefined;
    let olderCursor: string | null | undefined;
    let olderTurnsFailed: boolean | undefined;
    let inherited: ThreadSnapshotResponse["inherited"];
    if (turnLimit !== undefined) {
      const firstUnsettled = turns.find(
        (turn) =>
          turn.status === "pending" ||
          turn.status === "streaming" ||
          turn.status === "awaiting_answer",
      );
      // Transcript cursors require anchor < firstUnsettled.position; anchoring on an unsettled
      // turn causes readTranscriptPage to reject the cursor with InvalidTranscriptCursorError.
      const settledAnchorPosition = firstUnsettled
        ? firstUnsettled.position - 1
        : turns.at(-1)?.position;
      const oldestWindowPosition = windowTurns[0]?.position;
      const canPageBeforeLocal =
        settledAnchorPosition !== undefined &&
        oldestWindowPosition !== undefined &&
        settledAnchorPosition >= oldestWindowPosition;

      const reportForkHistoryError = (error: unknown) => {
        if (!options?.eventSink) return;
        emitEvent(options.eventSink, {
          level: "error",
          source: "threads.snapshot",
          name: "fork_history.failed",
          correlation: { threadId },
          payload: unknownToEventPayload(error),
        });
      };

      if (thread.originType === "fork" && !hasOlderLocal && windowTurns.length < turnLimit) {
        const remaining = turnLimit - windowTurns.length;
        const beforeLocalCursor = canPageBeforeLocal
          ? encodeHistoryBeforeCursor({
              threadId,
              anchorPosition: settledAnchorPosition,
              beforePosition: oldestWindowPosition,
              range: "effective",
            })
          : undefined;
        try {
          const inheritedPage = await readTranscriptPage(repos, thread, {
            range: beforeLocalCursor ? "effective" : "inherited",
            order: "newest_first",
            unit: "turn",
            limit: remaining,
            crossSegments: true,
            ...(beforeLocalCursor ? { cursor: beforeLocalCursor } : {}),
          });
          const ownerByTurnId: Record<string, string> = {};
          const inheritedTurns: Turn[] = [];
          for (const entry of inheritedPage.entries) {
            if (entry.ownerThreadId === threadId) continue;
            ownerByTurnId[entry.turn.id] = entry.ownerThreadId;
            inheritedTurns.push({
              ...entry.turn,
              blocks: toClientSafeBlocks(entry.blocks),
            });
          }
          inherited = {
            turns: inheritedTurns,
            ownerByTurnId,
            owners: inheritedPage.owners,
          };
          hasOlderTurns = inheritedPage.hasMore;
          olderCursor = inheritedPage.hasMore ? (inheritedPage.nextCursor ?? null) : null;
        } catch (error) {
          reportForkHistoryError(error);
          hasOlderTurns = true;
          olderCursor = beforeLocalCursor ?? null;
          olderTurnsFailed = true;
        }
      } else if (hasOlderLocal || thread.originType === "fork") {
        let forkHistoryFailed = false;
        if (thread.originType === "fork") {
          try {
            const resolution = await resolveTranscriptSpans(repos, thread);
            inherited = { turns: [], ownerByTurnId: {}, owners: resolution.owners };
          } catch (error) {
            reportForkHistoryError(error);
            forkHistoryFailed = true;
          }
        }
        if (canPageBeforeLocal) {
          hasOlderTurns = true;
          olderCursor = encodeHistoryBeforeCursor({
            threadId,
            anchorPosition: settledAnchorPosition,
            beforePosition: oldestWindowPosition,
            range: "effective",
          });
        } else if (forkHistoryFailed) {
          hasOlderTurns = true;
          olderCursor = null;
          olderTurnsFailed = true;
        } else {
          hasOlderTurns = false;
          olderCursor = null;
        }
      } else {
        hasOlderTurns = false;
        olderCursor = null;
      }
    }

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
      ...(hasOlderTurns !== undefined ? { hasOlderTurns } : {}),
      ...(olderCursor !== undefined ? { olderCursor } : {}),
      ...(olderTurnsFailed ? { olderTurnsFailed: true } : {}),
      ...(inherited !== undefined ? { inherited } : {}),
    };
  });
}
