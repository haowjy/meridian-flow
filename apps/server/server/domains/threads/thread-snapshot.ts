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
import { readTranscriptPage } from "./domain/transcript-page.js";
import type {
  BlockRepository,
  ModelResponseRepository,
  ThreadRepositories,
  ThreadRepository,
  ThreadRunStateReader,
  ThreadStatusReader,
  TurnRepository,
} from "./ports/index.js";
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

export function sumThreadUsage(
  responses: readonly Partial<
    Pick<
      ModelResponse,
      "inputTokens" | "cacheReadTokens" | "cacheWriteTokens" | "outputTokens" | "cacheReset"
    >
  >[],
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

const DEFAULT_SNAPSHOT_TURN_LIMIT = 50;

export async function buildThreadSnapshot(
  repos: ThreadSnapshotRepositories,
  hub: Pick<ThreadEventHub, "headSeq" | "readModelProjectionWatermark">,
  statusReader: ThreadStatusReader & ThreadRunStateReader,
  threadId: ThreadId,
  knownThread?: Thread,
  options?: { limit?: number },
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

    const limit = options?.limit ?? DEFAULT_SNAPSHOT_TURN_LIMIT;
    const [
      headSeq,
      page,
      deliveries,
      responses,
      projectionWatermark,
      activity,
      runState,
      status,
      chatState,
    ] = await Promise.all([
      hub.headSeq(threadId),
      readTranscriptPage(repos, thread, {
        order: "newest_first",
        unit: "turn",
        limit,
        crossSegments: true,
      }),
      repos.turns.listMessageDeliveries(threadId),
      repos.modelResponses.listByThread(threadId),
      hub.readModelProjectionWatermark(threadId),
      readThreadActivity(
        { threads: repos.threads, statusReader, executionReports: repos.executionReports },
        threadId,
      ),
      statusReader.readRunState(threadId),
      statusReader.read(threadId),
      repos.chatStates.read(threadId),
    ]);

    const responsesByTurn = groupBy(responses, (response) => response.turnId);
    const localEntries: { turn: Turn; blocks: Block[] }[] = [];
    const inheritedTurns: Turn[] = [];
    const inheritedOwnerByTurnId: Record<string, string> = {};

    for (const entry of page.entries) {
      if (entry.ownerThreadId === threadId) {
        localEntries.push({ turn: entry.turn, blocks: entry.blocks });
      } else {
        inheritedOwnerByTurnId[entry.turn.id] = entry.ownerThreadId;
        inheritedTurns.push({
          ...entry.turn,
          blocks: toClientSafeBlocks(entry.blocks),
        });
      }
    }
    if (page.unsettledTail) {
      for (let i = page.unsettledTail.length - 1; i >= 0; i -= 1) {
        const entry = page.unsettledTail[i];
        if (!entry) continue;
        if (entry.turn.threadId === threadId) {
          localEntries.push(entry);
        } else {
          inheritedOwnerByTurnId[entry.turn.id] = entry.turn.threadId;
          inheritedTurns.push({
            ...entry.turn,
            blocks: toClientSafeBlocks(entry.blocks),
          });
        }
      }
    }

    const siblings = groupBy(localEntries, (entry) => entry.turn.prevTurnId);
    const siblingIds = new Map(
      [...siblings].map(([parent, children]) => [parent, children.map((entry) => entry.turn.id)]),
    );
    const threadTurns = localEntries.map(
      ({ turn, blocks }): Turn => ({
        ...turn,
        blocks: toClientSafeBlocks(blocks),
        responses: responsesByTurn.get(turn.id) ?? [],
        siblingIds: siblingIds.get(turn.prevTurnId) as string[],
        delivery: turn.role === "user" ? (deliveries.get(turn.id) ?? null) : null,
      }),
    );

    const inherited: ThreadSnapshotResponse["inherited"] =
      thread.originType === "fork"
        ? {
            turns: inheritedTurns,
            ownerByTurnId: inheritedOwnerByTurnId,
            owners: page.owners,
          }
        : undefined;

    const threadUsage = sumThreadUsage(responses);
    const nextSeq = (headSeq + 1n).toString();
    const resumeAfterSeq = projectionWatermark.toString();
    const threadAsks = await repos.asks.listByTurnIds(threadTurns.map((turn) => turn.id));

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
      hasOlderTurns: page.hasMore,
      olderCursor: page.hasMore ? (page.nextCursor ?? null) : null,
      ...(inherited !== undefined ? { inherited } : {}),
    };
  });
}
