import type { DocumentRevisionEvidence } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { SavedExecutionReport } from "@meridian/contracts/spawn";
import {
  type Block,
  isTerminalTurnStatus,
  type JsonObject,
  type Thread,
  type Turn,
} from "@meridian/contracts/threads";
import { estimateModelPartTokens, type TokenizerFamily } from "@meridian-flow/runtime/gateway";
import { z } from "zod";
import type { OwnerLookup } from "../../context/index.js";
import type { ThreadRepositories, TranscriptOwner } from "../../threads/index.js";
import { bakeAt, resolveTranscriptSpans } from "../../threads/index.js";
import { withoutDocumentBody } from "../tools/document-text.js";
import type { ToolRegistry } from "../tools/types.js";
import { shortenCallArgs } from "./history-call-line.js";
import {
  type DescribedBlock,
  describeBlock,
  describeTurn,
  editEvidence,
  editRecord,
  type HistoryInclude,
  historyTime,
  toolPairMap,
} from "./history-item.js";
import {
  formatToolCallSummary,
  type HiddenTurnCounts,
  type HistoryItem,
  type HistoryPageOptions,
  type HistoryResult,
  type HistorySearchMatch,
  type HistorySearchScope,
  type HistoryToolCallEntry,
  type HistoryTurn,
  renderPageTurn,
  renderPageTurnBody,
  reportContent,
  type SavedReportView,
} from "./history-result.js";
import {
  buildHistoryEntries,
  clampNote,
  type HistoryEntryHeader,
  parseWindowMode,
  selectHistoryWindow,
  shrinkWindowToBudget,
} from "./history-window.js";
import {
  handoffCutoffTurnId,
  resolveReadableThread,
  threadReadError,
} from "./resolve-readable-thread.js";

const INCLUDES = [
  "tools",
  "system_prompt",
  "timestamps",
] as const satisfies readonly HistoryInclude[];

const EXPAND_FORMAT = 'expected a turn number such as 4, or "4.7"';

export const ThreadHistoryInputSchema = z
  .object({
    ref: z
      .string()
      .min(1)
      .describe('Conversation ref such as c3 or p12, or "current"; omit for this conversation.')
      .optional(),
    query: z
      .string()
      .min(1)
      .describe(
        'Case-insensitive search across the conversation. Searches messages, compaction summaries, and system notifications by default; pass include: ["tools"] to also search tool calls and non-final assistant messages, or tools: [...] to search matching tool calls only. Combines with from/before/user_only.',
      )
      .optional(),
    expand: z
      .union([z.number().int().min(1), z.string().regex(/^\d+(\.\d+)?$/u, EXPAND_FORMAT)], {
        error: EXPAND_FORMAT,
      })
      .describe(
        'Turn number (e.g. 4) to list all items/tool calls in that turn, or "4.7" to expand item 7 in full (full tool args + output).',
      )
      .optional(),
    around: z
      .number()
      .int()
      .min(1)
      .describe("Turn N with its neighbors (default 8 turns).")
      .optional(),
    from: z
      .number()
      .int()
      .min(1)
      .describe("Start at turn N forward. Combine with before for range [from, before).")
      .optional(),
    before: z
      .number()
      .int()
      .min(1)
      .describe("Turns ending just before turn N (what Earlier: prints).")
      .optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .describe(
        "Max turns per page (default 8), or max matches/tool calls for query/tools (default 30).",
      )
      .optional(),
    user_only: z
      .boolean()
      .describe("Only user/writer messages, keeping their real 1-based turn numbers.")
      .optional(),
    tools: z
      .array(z.string().min(1))
      .min(1)
      .describe(
        'List matching tool calls across the conversation (tool names, or ["*"] for all), or within from/before/around.',
      )
      .optional(),
    include: z
      .array(z.enum(INCLUDES))
      .describe(
        'Extra detail: "tools" (tool calls and non-final assistant messages inline), "system_prompt", "timestamps".',
      )
      .optional(),
  })
  .strict();
export type ThreadHistoryInput = z.input<typeof ThreadHistoryInputSchema>;

const PAGE_TOKENS = 8000;
const ITEM_TOKENS = 2000;
const EXPAND_TOKENS = 16000;
const SYSTEM_PROMPT_TOKENS = 4000;
const REPORT_LINES = 20;
const DEFAULT_PAGE_LIMIT = 8;
const DEFAULT_SEARCH_LIMIT = 30;
const DEFAULT_TOOLS_LIMIT = 30;
const HYDRATE_BATCH_SIZE = 40;
const TOOLS_HYDRATE_BATCH_SIZE = 25;
const SEARCH_SNIPPET_CHARS = 160;

interface TurnSegment {
  turn: Turn;
  blocks: Block[];
}

interface HydratedEntry {
  header: HistoryEntryHeader;
  turn: Turn;
  segments: TurnSegment[];
}

interface TurnMeasure {
  tokens: (value: string) => number;
  cap: (
    text: string,
    budget: number,
  ) => { text: string; truncated: boolean; shownTokens: number; totalTokens: number };
}

const UNBOUNDED_MEASURE: TurnMeasure = {
  tokens: () => 0,
  cap: (text) => ({ text, truncated: false, shownTokens: 0, totalTokens: 0 }),
};

function capper(tokenizer: TokenizerFamily): TurnMeasure {
  const tokens = (value: string) =>
    estimateModelPartTokens({ type: "text", text: value }, tokenizer);
  const cap: TurnMeasure["cap"] = (text, budget) => {
    const totalTokens = tokens(text);
    if (totalTokens <= budget)
      return { text, truncated: false, shownTokens: totalTokens, totalTokens };
    if (budget <= 0) return { text: "", truncated: true, shownTokens: 0, totalTokens };
    const chars = Array.from(text);
    let lo = 0;
    let hi = chars.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (tokens(chars.slice(0, mid).join("")) <= budget) lo = mid;
      else hi = mid - 1;
    }
    const kept = chars.slice(0, lo).join("");
    return { text: kept, truncated: true, shownTokens: tokens(kept), totalTokens };
  };
  return { tokens, cap };
}

function reportView(report: SavedExecutionReport, lines?: number): SavedReportView | undefined {
  if (report.outcome === null) return undefined;
  const content = reportContent(report.summary, report.payload, report.artifacts);
  const kept = lines === undefined ? content : content.split("\n").slice(0, lines).join("\n");
  return {
    outcome: report.outcome,
    source: report.source,
    reason: report.reason,
    partial: report.outcome !== "succeeded",
    content: kept,
    ...(kept !== content ? { truncated: true as const } : {}),
  };
}

async function reportsByTurn(
  repos: Pick<ThreadRepositories, "executionReports">,
  target: Thread,
): Promise<ReadonlyMap<string, SavedExecutionReport>> {
  if (target.kind !== "subagent") return new Map();
  const reports = await repos.executionReports.listFinishedByChild(target.id as ThreadId);
  return new Map(
    reports.flatMap((report) =>
      report.terminalTurnId ? [[report.terminalTurnId as string, report] as const] : [],
    ),
  );
}

function reportForSegments(
  segments: readonly TurnSegment[],
  reports: ReadonlyMap<string, SavedExecutionReport>,
): SavedExecutionReport | undefined {
  return segments
    .map((segment) => reports.get(segment.turn.id))
    .filter((item): item is SavedExecutionReport => item !== undefined)
    .at(-1);
}

type Tool = Extract<DescribedBlock, { kind: "tool" }>;
const toolState = (
  described: Tool,
  live: boolean,
): Extract<HistoryItem, { kind: "tool" }>["state"] =>
  described.isError ? "error" : described.open ? (live ? "running" : "cancelled") : "done";

function safeShortArgs(described: Tool): JsonObject | null {
  if (described.withheld) return null;
  return shortenCallArgs(
    described.tool,
    described.write ? withoutDocumentBody(described.args) : described.args,
  );
}

const lineEvidence = (described: Tool) =>
  described.write && !described.withheld ? editEvidence(described) : [];

const TOOL_TARGET_KEYS = [
  "path",
  "file_path",
  "uri",
  "target",
  "ref",
  "query",
  "pattern",
  "command",
  "name",
  "handle",
] as const;

function shortToolTarget(
  described: Tool,
  safeArgs: JsonObject | null = safeShortArgs(described),
): string | undefined {
  if (safeArgs) {
    for (const key of TOOL_TARGET_KEYS) {
      const value = safeArgs[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value.replace(/\s+/gu, " ").trim();
      }
    }
    const stringValues = Object.values(safeArgs).filter(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    );
    if (stringValues.length === 1 && stringValues[0]) {
      return stringValues[0].replace(/\s+/gu, " ").trim();
    }
  }
  const docUri = described.documents[0]?.uri;
  return docUri ? docUri.trim() : undefined;
}

const callItem = (described: Tool, live: boolean) => {
  const args = safeShortArgs(described);
  const target = shortToolTarget(described, args);
  return {
    kind: "tool" as const,
    tool: described.tool,
    ...(target ? { target } : {}),
    args,
    state: toolState(described, live),
    ...(described.summary ? { summary: described.summary } : {}),
  };
};

function summarizeToolCalls(calls: readonly Tool[]): string {
  const counts = new Map<string, number>();
  for (const call of calls) {
    const target = shortToolTarget(call);
    const base = target ? `${call.tool} ${target}` : call.tool;
    const label = call.isError ? `${base} (failed)` : base;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const entries = [...counts.entries()];
  const MAX_SHOWN = 8;
  const shown = entries
    .slice(0, MAX_SHOWN)
    .map(([label, count]) => (count === 1 ? label : `${label} ×${count}`));
  if (entries.length > MAX_SHOWN) {
    shown.push(`+${entries.length - MAX_SHOWN} more`);
  }
  return shown.join(" · ");
}

function uniqueDocuments(documents: readonly DocumentRevisionEvidence[]) {
  return [...new Map(documents.map((ref) => [ref.documentId, ref])).values()];
}

function ownerRefFor(
  turn: Turn,
  target: Thread,
  owners: readonly TranscriptOwner[],
): string | undefined {
  return turn.threadId !== target.id
    ? owners.find((owner) => owner.threadId === turn.threadId)?.ref
    : undefined;
}

async function loadLineageEntries(
  repos: Pick<ThreadRepositories, "threads" | "turns">,
  target: Thread,
  options?: { caller?: Thread; leafTurnIdOverride?: TurnId | null },
): Promise<{ entries: HistoryEntryHeader[]; owners: TranscriptOwner[] }> {
  const currentThread =
    (await repos.threads.findByIdIncludingDeleted(target.id as ThreadId)) ?? target;

  if (options?.leafTurnIdOverride !== undefined) {
    const resolution = await resolveTranscriptSpans(
      repos,
      currentThread,
      new Set(),
      options.leafTurnIdOverride,
    );
    const headers = await repos.turns.listVisibleLineageTurns(resolution.spans);
    return { entries: buildHistoryEntries(headers), owners: resolution.owners };
  }

  let resolution = await resolveTranscriptSpans(repos, currentThread);
  let headers = await repos.turns.listVisibleLineageTurns(resolution.spans);

  if (options?.caller) {
    const cutoffId = await handoffCutoffTurnId(options.caller, currentThread, repos.turns);
    if (cutoffId && !headers.some((header) => header.id === cutoffId)) {
      resolution = await resolveTranscriptSpans(
        repos,
        currentThread,
        new Set(),
        cutoffId as TurnId,
      );
      headers = await repos.turns.listVisibleLineageTurns(resolution.spans);
    }
  }

  return { entries: buildHistoryEntries(headers), owners: resolution.owners };
}

async function hydrateEntries(
  repos: Pick<ThreadRepositories, "turns">,
  entries: readonly HistoryEntryHeader[],
): Promise<HydratedEntry[]> {
  const turnIds = entries.flatMap((entry) => entry.turnIds);
  if (turnIds.length === 0) return [];
  const hydratedById = await repos.turns.loadTurnsWithBlocks(turnIds);
  return entries.flatMap((header) => {
    const segments: TurnSegment[] = [];
    for (const id of header.turnIds) {
      const hydrated = hydratedById.get(id);
      if (hydrated) segments.push(hydrated);
    }
    const primaryTurn = hydratedById.get(header.tail.id as TurnId)?.turn ?? segments.at(-1)?.turn;
    return primaryTurn ? [{ header, turn: primaryTurn, segments }] : [];
  });
}

async function loadSystemPrompt(
  repos: ThreadRepositories,
  target: Thread,
  focusTurn: Turn | undefined,
  cap: TurnMeasure["cap"],
): Promise<string | undefined> {
  const bake = focusTurn
    ? await bakeAt(repos, focusTurn)
    : target.initialPromptBakeId
      ? await repos.promptBakes.findById(target.initialPromptBakeId)
      : null;
  if (!bake) return undefined;
  const capped = cap(bake.staticSystemPrompt, SYSTEM_PROMPT_TOKENS);
  return `${capped.text}${capped.truncated ? "\n[prompt truncated]" : ""}`;
}

interface Projection {
  repos: ThreadRepositories;
  registry: ToolRegistry;
  target: Thread;
  entries: HistoryEntryHeader[];
  owners: TranscriptOwner[];
  include: ReadonlySet<HistoryInclude>;
  tokenizer: TokenizerFamily;
}

export async function readThreadHistory(input: {
  repos: ThreadRepositories;
  registry: ToolRegistry;
  caller: Thread;
  input: ThreadHistoryInput;
  tokenizer: TokenizerFamily;
  chatFiles?: OwnerLookup;
}) {
  const { repos, caller } = input;
  return repos.readSnapshot(async () => {
    const resolved = await resolveReadableThread({
      caller,
      ref: input.input.ref,
      threads: repos.threads,
      turns: repos.turns,
      chatFiles: input.chatFiles,
    });
    if (!resolved.ok) return resolved;
    const { entries, owners } = await loadLineageEntries(repos, resolved.target, { caller });
    const projection: Projection = {
      repos,
      registry: input.registry,
      target: resolved.target,
      entries,
      owners,
      include: new Set(input.input.include ?? []),
      tokenizer: input.tokenizer,
    };
    if (input.input.expand !== undefined) return expandHistory(projection, input.input.expand);
    if (input.input.query !== undefined) return searchHistory(projection, input.input);
    if (input.input.tools !== undefined) return readToolsPage(projection, input.input);
    return readHistoryPage(projection, input.input);
  });
}

function projectEntryBlocks(input: { segments: readonly TurnSegment[]; registry: ToolRegistry }) {
  const described: Array<{
    index: number;
    turn: Turn;
    item: Exclude<DescribedBlock, { kind: "merged" }>;
  }> = [];
  let nextIndex = 0;
  for (const { turn, blocks } of input.segments) {
    const toolPairs = toolPairMap(blocks);
    const sorted = [...blocks].sort((left, right) => left.sequence - right.sequence);
    for (const block of sorted) {
      const item = describeBlock({
        turn,
        block,
        registry: input.registry,
        toolPairs,
      });
      if (item.kind === "merged") continue;
      described.push({ index: ++nextIndex, turn, item });
    }
  }
  return { described };
}

function lastAssistantMessagePosition(
  role: "user" | "assistant" | "system",
  described: readonly { index: number; item: DescribedBlock }[],
): number {
  if (role !== "assistant") return -1;
  for (let i = described.length - 1; i >= 0; i -= 1) {
    const item = described[i]?.item;
    if (item?.kind === "message" && item.text.trim().length > 0) return i;
  }
  return -1;
}

const EMPTY_INCLUDE: ReadonlySet<HistoryInclude> = new Set();
const EMPTY_REPORTS: ReadonlyMap<string, SavedExecutionReport> = new Map();

function buildPageTurn(input: {
  entry: HydratedEntry;
  target: Thread;
  owners: readonly TranscriptOwner[];
  registry: ToolRegistry;
  include: ReadonlySet<HistoryInclude>;
  reports: ReadonlyMap<string, SavedExecutionReport>;
  measure: TurnMeasure;
}): { historyTurn: HistoryTurn; usedTokens: number } {
  const { entry, target, owners, registry, include, reports, measure } = input;
  const { header, turn, segments } = entry;
  const heading = describeTurn(turn);
  const showTools = include.has("tools");
  const { described } = projectEntryBlocks({ segments, registry });
  const lastMsgPos = lastAssistantMessagePosition(heading.role, described);

  const toolCalls: Tool[] = [];
  const attachments: string[] = [];
  const seenAttachments = new Set<string>();
  const items: HistoryItem[] = [];
  let usedTokens = 10;
  let hiddenEarlierMessages = 0;
  let hiddenToolCalls = 0;
  let hiddenThinking = 0;
  let hiddenSystem = 0;

  for (let pos = 0; pos < described.length; pos += 1) {
    const entryItem = described[pos];
    if (!entryItem) continue;
    const { index, turn: itemTurn, item } = entryItem;
    const live = !isTerminalTurnStatus(itemTurn.status);

    if (item.kind === "thinking") {
      hiddenThinking += 1;
      continue;
    }

    if (item.kind === "card") {
      continue;
    }

    if (item.kind === "system") {
      hiddenSystem += 1;
      continue;
    }

    if (item.kind === "reference") {
      const label = item.unavailable ? item.text : item.uri;
      if (!seenAttachments.has(label)) {
        seenAttachments.add(label);
        attachments.push(label);
      }
      continue;
    }

    if (item.kind === "message") {
      if (heading.role === "assistant" && !showTools && pos !== lastMsgPos) {
        if (item.text.trim().length > 0) hiddenEarlierMessages += 1;
        continue;
      }
      const capped = measure.cap(item.text, EXPAND_TOKENS);
      usedTokens += capped.shownTokens;
      items.push({
        kind: "message",
        index,
        text: capped.text,
        tokens: capped.totalTokens,
        ...(capped.truncated
          ? {
              truncated: true as const,
              truncatedTokens: Math.max(1, capped.totalTokens - capped.shownTokens),
            }
          : {}),
      });
      continue;
    }

    // item.kind === "tool"
    toolCalls.push(item);
    if (!showTools) {
      hiddenToolCalls += 1;
      continue;
    }
    usedTokens += 6;
    items.push({
      ...callItem(item, live),
      index,
      compact: true as const,
    });
  }

  if (attachments.length > 0) {
    usedTokens += measure.tokens(`Attached: ${attachments.join(", ")}`) + 4;
  }

  const saved = reportForSegments(segments, reports);
  const report = saved ? reportView(saved, REPORT_LINES) : undefined;
  if (report) usedTokens += measure.tokens(report.content) + 20;

  const hasVisibleContent =
    items.some((item) => item.kind !== "message" || Boolean(item.text?.trim())) ||
    attachments.length > 0;
  const toolsSummary =
    !showTools && !hasVisibleContent && !report && toolCalls.length > 0
      ? summarizeToolCalls(toolCalls)
      : undefined;
  if (toolsSummary) usedTokens += measure.tokens(toolsSummary) + 12;

  const hidden: HiddenTurnCounts = {
    ...(hiddenEarlierMessages > 0 ? { earlierMessages: hiddenEarlierMessages } : {}),
    ...(hiddenToolCalls > 0 ? { toolCalls: hiddenToolCalls } : {}),
    ...(hiddenThinking > 0 ? { thinking: hiddenThinking } : {}),
    ...(hiddenSystem > 0 ? { system: hiddenSystem } : {}),
  };
  const hasHidden =
    hiddenEarlierMessages > 0 || hiddenToolCalls > 0 || hiddenThinking > 0 || hiddenSystem > 0;
  if (hasHidden && toolsSummary === undefined) usedTokens += 12;

  const from = ownerRefFor(turn, target, owners);
  return {
    historyTurn: {
      number: header.ordinal,
      role: heading.role,
      label: heading.label,
      ...(from ? { from } : {}),
      ...(include.has("timestamps") ? { at: historyTime(turn) } : {}),
      items,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(toolsSummary !== undefined ? { toolsSummary } : {}),
      ...(hasHidden ? { hidden } : {}),
      ...(report ? { report } : {}),
      ...(heading.cancelled ? { cancelled: true as const } : {}),
    },
    usedTokens,
  };
}

function parseToolFilter(
  tools: readonly string[] | undefined,
): { all: boolean; names: ReadonlySet<string> } | null {
  if (!tools || tools.length === 0) return null;
  return { all: tools.includes("*"), names: new Set(tools) };
}

function matchesToolFilter(
  filter: { all: boolean; names: ReadonlySet<string> },
  toolName: string,
): boolean {
  return filter.all || filter.names.has(toolName);
}

function extractEntryToolCalls(
  entry: HydratedEntry,
  filter: { all: boolean; names: ReadonlySet<string> },
  registry: ToolRegistry,
): HistoryToolCallEntry[] {
  const { described } = projectEntryBlocks({ segments: entry.segments, registry });
  const calls: HistoryToolCallEntry[] = [];
  for (const { index, turn: itemTurn, item } of described) {
    if (item.kind !== "tool" || !matchesToolFilter(filter, item.tool)) continue;
    const targetLabel = shortToolTarget(item);
    const live = !isTerminalTurnStatus(itemTurn.status);
    calls.push({
      turn: entry.header.ordinal,
      index,
      tool: item.tool,
      ...(targetLabel ? { target: targetLabel } : {}),
      state: toolState(item, live),
      ...(item.summary ? { summary: item.summary } : {}),
    });
  }
  return calls;
}

async function readToolsPage(p: Projection, input: ThreadHistoryInput) {
  const { repos, target, entries } = p;
  const filter = parseToolFilter(input.tools);
  if (!filter || !input.tools) return readHistoryPage(p, input);

  const totalTurns = entries.length;
  const ref = target.ref as string;
  const navBase: Pick<ThreadHistoryInput, "ref" | "tools" | "limit"> = {
    ref,
    tools: input.tools,
    ...(input.limit !== undefined ? { limit: input.limit } : {}),
  };

  if (totalTurns === 0) {
    const result: HistoryResult = {
      ref,
      view: "tools",
      tools: input.tools,
      totalTurns: 0,
      calls: [],
    };
    return { output: result, metadata: { documentRevisions: [] } };
  }

  // `around` stays entry-windowed (default 8 entries) with clamping.
  if (input.around !== undefined) {
    const mode = parseWindowMode(input, DEFAULT_PAGE_LIMIT);
    const window = selectHistoryWindow(entries, mode);
    const matchingTurnIds = new Set(
      await repos.turns.findMatchingTurnIds({
        turnIds: window.entries.flatMap((entry) => entry.turnIds),
        blockTypes: ["tool_use"],
        ...(filter.all ? {} : { toolNames: [...filter.names] }),
      }),
    );
    const toHydrate = window.entries.filter((entry) =>
      entry.turnIds.some((id) => matchingTurnIds.has(id)),
    );
    const hydrated = await hydrateEntries(repos, toHydrate);
    const calls = hydrated.flatMap((entry) => extractEntryToolCalls(entry, filter, p.registry));
    const first = window.entries[0];
    const last = window.entries.at(-1);
    const note = window.clamped ? clampNote(input.around, totalTurns) : undefined;
    const result: HistoryResult = {
      ref,
      view: "tools",
      tools: input.tools,
      totalTurns,
      ...(first ? { windowStart: first.ordinal } : {}),
      ...(last ? { windowEnd: last.ordinal } : {}),
      ...(note ? { note } : {}),
      calls,
      ...(window.hasEarlier && first ? { earlier: { ...navBase, before: first.ordinal } } : {}),
      ...(window.hasLater && last ? { later: { ...navBase, from: last.ordinal + 1 } } : {}),
    };
    return { output: result, metadata: { documentRevisions: [] } };
  }

  // Whole conversation (or [from, before) / before) paged by count of matching tool calls.
  const callLimit = input.limit ?? DEFAULT_TOOLS_LIMIT;
  const clamped = input.from !== undefined && input.from > totalTurns;
  const note = clamped && input.from !== undefined ? clampNote(input.from, totalTurns) : undefined;
  const backward = input.from === undefined && input.before !== undefined;

  let rangeEntries: HistoryEntryHeader[];
  if (clamped) {
    rangeEntries = entries.slice(Math.max(0, totalTurns - DEFAULT_PAGE_LIMIT));
  } else {
    rangeEntries = entries.filter(
      (entry) =>
        (input.from === undefined || entry.ordinal >= input.from) &&
        (input.before === undefined || entry.ordinal < input.before),
    );
  }

  if (rangeEntries.length === 0) {
    const result: HistoryResult = {
      ref,
      view: "tools",
      tools: input.tools,
      totalTurns,
      ...(note ? { note } : {}),
      calls: [],
    };
    return { output: result, metadata: { documentRevisions: [] } };
  }

  const candidateTurnIds = rangeEntries.flatMap((entry) =>
    entry.kind === "assistant" ? entry.turnIds : [],
  );
  const matchingTurnIds = new Set(
    await repos.turns.findMatchingTurnIds({
      turnIds: candidateTurnIds,
      blockTypes: ["tool_use"],
      ...(filter.all ? {} : { toolNames: [...filter.names] }),
    }),
  );
  const matchingEntries = rangeEntries.filter((entry) =>
    entry.turnIds.some((id) => matchingTurnIds.has(id)),
  );
  const ordered = backward ? [...matchingEntries].reverse() : matchingEntries;

  const collected: Array<{ ordinal: number; calls: HistoryToolCallEntry[] }> = [];
  let totalCalls = 0;
  let stoppedEarly = false;

  for (let i = 0; i < ordered.length; i += TOOLS_HYDRATE_BATCH_SIZE) {
    const batch = ordered.slice(i, i + TOOLS_HYDRATE_BATCH_SIZE);
    const hydrated = await hydrateEntries(repos, batch);
    for (const entry of hydrated) {
      const entryCalls = extractEntryToolCalls(entry, filter, p.registry);
      if (entryCalls.length === 0) continue;
      if (totalCalls > 0 && totalCalls + entryCalls.length > callLimit) {
        stoppedEarly = true;
        break;
      }
      collected.push({ ordinal: entry.header.ordinal, calls: entryCalls });
      totalCalls += entryCalls.length;
    }
    if (stoppedEarly) break;
  }

  if (backward) collected.reverse();
  const calls = collected.flatMap((item) => item.calls);

  const rangeFirst = rangeEntries[0];
  const rangeLast = rangeEntries.at(-1);
  if (!rangeFirst || !rangeLast) {
    const result: HistoryResult = {
      ref,
      view: "tools",
      tools: input.tools,
      totalTurns,
      ...(note ? { note } : {}),
      calls: [],
    };
    return { output: result, metadata: { documentRevisions: [] } };
  }
  const rangeStart = rangeFirst.ordinal;
  const rangeEnd = rangeLast.ordinal;
  const firstCollected = collected[0];
  const lastCollected = collected.at(-1);
  const windowStart =
    backward && stoppedEarly && firstCollected ? firstCollected.ordinal : rangeStart;
  const windowEnd = !backward && stoppedEarly && lastCollected ? lastCollected.ordinal : rangeEnd;

  const hasEarlier = windowStart > 1;
  const hasLater = windowEnd < totalTurns;

  const result: HistoryResult = {
    ref,
    view: "tools",
    tools: input.tools,
    totalTurns,
    windowStart,
    windowEnd,
    ...(note ? { note } : {}),
    calls,
    ...(hasEarlier ? { earlier: { ...navBase, before: windowStart } } : {}),
    ...(hasLater ? { later: { ...navBase, from: windowEnd + 1 } } : {}),
  };
  return { output: result, metadata: { documentRevisions: [] } };
}

async function readHistoryPage(p: Projection, input: ThreadHistoryInput) {
  const { repos, target, entries, owners, include } = p;
  const measure = capper(p.tokenizer);
  const userOnly = input.user_only === true;
  const mode = parseWindowMode(input, DEFAULT_PAGE_LIMIT);
  const window = selectHistoryWindow(entries, mode, { userOnly });

  const [hydrated, reports] = await Promise.all([
    hydrateEntries(repos, window.entries),
    reportsByTurn(repos, target),
  ]);

  const firstConv = hydrated[0];
  const lastConv = hydrated.at(-1);

  let focusEntry: HydratedEntry | undefined;
  if (hydrated.length > 0) {
    if (mode.kind === "around" && !window.clamped) {
      focusEntry = hydrated[0];
      for (const entry of hydrated) {
        if (
          Math.abs(entry.header.ordinal - mode.around) <
          Math.abs((focusEntry?.header.ordinal ?? 0) - mode.around)
        ) {
          focusEntry = entry;
        }
      }
    } else if (mode.kind === "from" && !window.clamped) {
      focusEntry = firstConv;
    } else {
      focusEntry = lastConv;
    }
  }

  const systemPromptFocusTurn =
    mode.kind === "around" && !window.clamped ? focusEntry?.turn : lastConv?.turn;
  const systemPrompt = include.has("system_prompt")
    ? await loadSystemPrompt(repos, target, systemPromptFocusTurn, measure.cap)
    : undefined;

  const builtEntries = hydrated.map((entry) => {
    const built = buildPageTurn({
      entry,
      target,
      owners,
      registry: p.registry,
      include,
      reports,
      measure,
    });
    return {
      ordinal: entry.header.ordinal,
      usedTokens: built.usedTokens,
      settled: entry.header.settled,
      built,
    };
  });

  const shrunk = shrinkWindowToBudget({
    entries: builtEntries,
    mode,
    clamped: window.clamped,
    budgetTokens: PAGE_TOKENS - (systemPrompt ? measure.tokens(systemPrompt) : 0),
    windowHasEarlier: window.hasEarlier,
    windowHasLater: window.hasLater,
    windowFirstLaterOrdinal: window.firstLaterOrdinal,
  });

  const keptAll = [...shrunk.keptSettled, ...shrunk.keptLive];
  const shownFirst = keptAll[0];
  const shownLast = keptAll.at(-1);

  const settled: HistoryTurn[] = shrunk.keptSettled.map((item) => item.built.historyTurn);
  const inProgress: HistoryTurn[] = shrunk.keptLive.map((item) => item.built.historyTurn);

  const ref = target.ref as string;
  const pageOptions: HistoryPageOptions = {
    ...(userOnly ? { user_only: true } : {}),
    ...(input.include !== undefined && input.include.length > 0 ? { include: input.include } : {}),
  };
  const navBase: Pick<ThreadHistoryInput, "ref" | "user_only" | "include"> = {
    ref,
    ...pageOptions,
  };

  const note = window.clamped
    ? clampNote(
        mode.kind === "from" ? mode.from : mode.kind === "around" ? mode.around : 0,
        entries.length,
      )
    : undefined;

  const compactions = entries
    .filter((entry) => entry.kind === "compaction")
    .map((entry) => entry.ordinal);

  const result: HistoryResult = {
    ref,
    view: "page",
    totalTurns: entries.length,
    ...(shownFirst ? { windowStart: shownFirst.ordinal } : {}),
    ...(shownLast ? { windowEnd: shownLast.ordinal } : {}),
    compactions,
    ...(pageOptions.user_only || pageOptions.include ? { options: pageOptions } : {}),
    ...(note ? { note } : {}),
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    turns: settled,
    inProgress,
    ...(shrunk.hasEarlier && shownFirst
      ? { earlier: { ...navBase, before: shownFirst.ordinal } }
      : {}),
    ...(shrunk.hasLater && shrunk.firstLaterOrdinal !== undefined
      ? { later: { ...navBase, from: shrunk.firstLaterOrdinal } }
      : {}),
  };
  return { output: result, metadata: { documentRevisions: [] } };
}

function extractSnippet(text: string, queryLower: string): string | null {
  const normalized = text.replace(/\s+/gu, " ").trim();
  const idx = normalized.toLowerCase().indexOf(queryLower);
  if (idx === -1) return null;
  if (normalized.length <= SEARCH_SNIPPET_CHARS) return normalized;
  const half = Math.floor((SEARCH_SNIPPET_CHARS - queryLower.length) / 2);
  const start = Math.max(0, idx - Math.max(half, 20));
  const end = Math.min(normalized.length, start + SEARCH_SNIPPET_CHARS);
  const slice = normalized.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${slice}${end < normalized.length ? "…" : ""}`;
}

function matchSearchEntry(
  historyTurn: HistoryTurn,
  queryLower: string,
  toolFilter: { all: boolean; names: ReadonlySet<string> } | null,
): Array<{ snippet: string; itemIndex?: number }> {
  const hits: Array<{ snippet: string; itemIndex?: number }> = [];
  if (toolFilter) {
    for (const item of historyTurn.items) {
      if (item.kind !== "tool" || !matchesToolFilter(toolFilter, item.tool)) continue;
      const snippet = extractSnippet(formatToolCallSummary(item), queryLower);
      if (snippet !== null) {
        hits.push({ snippet, ...(item.index !== undefined ? { itemIndex: item.index } : {}) });
      }
    }
    return hits;
  }

  let lastAssistantMsgIdx = -1;
  if (historyTurn.role === "assistant") {
    for (let i = historyTurn.items.length - 1; i >= 0; i -= 1) {
      const item = historyTurn.items[i];
      if (item?.kind === "message" && item.text?.trim()) {
        lastAssistantMsgIdx = i;
        break;
      }
    }
  }

  const turnParts: string[] = [];
  for (let i = 0; i < historyTurn.items.length; i += 1) {
    const item = historyTurn.items[i];
    if (item?.kind !== "message" || !item.text) continue;
    if (historyTurn.role === "assistant" && i !== lastAssistantMsgIdx) continue;
    turnParts.push(item.text);
  }
  if (historyTurn.attachments?.length) {
    turnParts.push(`Attached: ${historyTurn.attachments.join(", ")}`);
  }
  if (historyTurn.toolsSummary) turnParts.push(historyTurn.toolsSummary);
  if (historyTurn.report?.content) turnParts.push(historyTurn.report.content);
  const turnSnippet = extractSnippet(turnParts.join("\n"), queryLower);
  if (turnSnippet !== null) hits.push({ snippet: turnSnippet });

  for (let i = 0; i < historyTurn.items.length; i += 1) {
    const item = historyTurn.items[i];
    if (!item) continue;
    let text: string | null = null;
    if (item.kind === "tool") text = formatToolCallSummary(item);
    else if (
      historyTurn.role === "assistant" &&
      item.kind === "message" &&
      item.text &&
      i !== lastAssistantMsgIdx
    )
      text = item.text;
    if (!text) continue;
    const snippet = extractSnippet(text, queryLower);
    if (snippet !== null) {
      hits.push({ snippet, ...(item.index !== undefined ? { itemIndex: item.index } : {}) });
    }
  }
  return hits;
}

async function searchHistory(p: Projection, input: ThreadHistoryInput) {
  const { repos, target, entries, owners, include } = p;
  const query = input.query ?? "";
  const queryLower = query.toLowerCase();
  const limit = input.limit ?? DEFAULT_SEARCH_LIMIT;
  const toolFilter = parseToolFilter(input.tools);
  const userOnly = toolFilter ? false : input.user_only === true;
  const showTools = toolFilter !== null || include.has("tools");

  const rangeEntries = entries.filter(
    (entry) =>
      (!userOnly || entry.role === "user") &&
      (input.from === undefined || entry.ordinal >= input.from) &&
      (input.before === undefined || entry.ordinal < input.before),
  );

  const blockTypes = toolFilter ? ["tool_use"] : ["text", "custom", "media"];
  if (!toolFilter && showTools) blockTypes.push("tool_use");

  const [matchedTurnIds, reports] = await Promise.all([
    repos.turns.findMatchingTurnIds({
      turnIds: rangeEntries.flatMap((entry) => entry.turnIds),
      blockTypes,
      query,
      ...(toolFilter && !toolFilter.all ? { toolNames: [...toolFilter.names] } : {}),
    }),
    reportsByTurn(repos, target),
  ]);
  const matchedSet = new Set(matchedTurnIds);

  const candidateEntries = rangeEntries.filter((entry) => {
    if (entry.turnIds.some((id) => matchedSet.has(id))) return true;
    if (!toolFilter && entry.kind === "compaction") {
      const instructions = (entry.head.metadata as JsonObject | null)?.instructions;
      if (typeof instructions === "string" && instructions.toLowerCase().includes(queryLower)) {
        return true;
      }
    }
    if (!toolFilter && reports.size > 0) {
      for (const id of entry.turnIds) {
        const saved = reports.get(id);
        if (!saved) continue;
        const view = reportView(saved, REPORT_LINES);
        if (view?.content.toLowerCase().includes(queryLower)) return true;
      }
    }
    return false;
  });

  const searchInclude: ReadonlySet<HistoryInclude> = toolFilter
    ? new Set<HistoryInclude>([
        "tools",
        ...(include.has("timestamps") ? (["timestamps"] as const) : []),
      ])
    : include;

  const matches: HistorySearchMatch[] = [];
  let hasMore = false;

  for (let i = 0; i < candidateEntries.length; i += HYDRATE_BATCH_SIZE) {
    const batch = candidateEntries.slice(i, i + HYDRATE_BATCH_SIZE);
    const hydrated = await hydrateEntries(repos, batch);
    for (const entry of hydrated) {
      const built = buildPageTurn({
        entry,
        target,
        owners,
        registry: p.registry,
        include: searchInclude,
        reports,
        measure: UNBOUNDED_MEASURE,
      });
      const entryHits = matchSearchEntry(built.historyTurn, queryLower, toolFilter);
      for (const matched of entryHits) {
        if (matches.length >= limit) {
          hasMore = true;
          break;
        }
        matches.push({
          number: entry.header.ordinal,
          ...(matched.itemIndex !== undefined ? { itemIndex: matched.itemIndex } : {}),
          label: built.historyTurn.label,
          ...(built.historyTurn.from ? { from: built.historyTurn.from } : {}),
          ...(built.historyTurn.at ? { at: built.historyTurn.at } : {}),
          snippet: matched.snippet,
        });
      }
      if (hasMore) break;
    }
    if (hasMore) break;
  }

  const scope: HistorySearchScope = toolFilter
    ? "tools"
    : userOnly
      ? "user"
      : showTools
        ? "messages_and_tools"
        : "messages";

  const result: HistoryResult = {
    ref: target.ref as string,
    view: "search",
    query,
    scope,
    matches,
    hasMore,
  };
  return { output: result, metadata: { documentRevisions: [] } };
}

async function expandHistory(p: Projection, expand: number | string) {
  const { repos, target, entries, owners } = p;
  const { tokens, cap } = capper(p.tokenizer);
  const [turnPart, itemPart] = String(expand).split(".");
  const requested = Number(turnPart);
  if (!Number.isSafeInteger(requested) || requested < 1)
    return threadReadError("item_not_found", "Invalid item handle");

  if (entries.length === 0)
    return threadReadError("item_not_found", `Turn ${requested} not found in ${target.ref}`);

  const clamped = requested > entries.length;
  const number = clamped ? entries.length : requested;
  const note = clamped ? clampNote(requested, entries.length, true) : undefined;
  const header = entries[number - 1];
  if (!header)
    return threadReadError("item_not_found", `Turn ${number} not found in ${target.ref}`);
  const [found] = await hydrateEntries(repos, [header]);
  if (!found) return threadReadError("item_not_found", `Turn ${number} not found in ${target.ref}`);

  const { turn, segments } = found;
  const heading = describeTurn(turn);
  const { described } = projectEntryBlocks({ segments, registry: p.registry });
  const ownerRef = ownerRefFor(turn, target, owners);
  const systemPrompt = p.include.has("system_prompt")
    ? await loadSystemPrompt(repos, target, turn, cap)
    : undefined;

  const historyTurn = (items: HistoryItem[], report?: SavedReportView): HistoryTurn => ({
    number,
    role: heading.role,
    label: heading.label,
    ...(ownerRef ? { from: ownerRef } : {}),
    ...(p.include.has("timestamps") ? { at: historyTime(turn) } : {}),
    items,
    ...(report ? { report } : {}),
    ...(heading.cancelled ? { cancelled: true as const } : {}),
  });
  const ref = target.ref as string;
  let budget = EXPAND_TOKENS - 200;

  if (itemPart !== undefined) {
    const k = Number(itemPart);
    const match = described.find((entry) => entry.index === k);
    if (!match)
      return threadReadError("item_not_found", `Item ${number}.${itemPart} not found in ${ref}`);
    const { item, turn: itemTurn } = match;
    const live = !isTerminalTurnStatus(itemTurn.status);
    let full: HistoryItem;
    const docs: DocumentRevisionEvidence[] = [];
    if (item.kind === "tool") {
      if (item.write) docs.push(...editEvidence(item));
      const args = cap(
        item.write ? editRecord(itemTurn, item.args) : JSON.stringify(item.args),
        budget,
      );
      budget -= args.shownTokens;
      const result = item.result !== undefined ? cap(item.result, Math.max(budget, 0)) : undefined;
      full = {
        ...callItem(item, live),
        index: k,
        ...(item.rawResult !== undefined ? { resultTokens: tokens(item.rawResult) } : {}),
        fullArgs: args.text,
        ...(result ? { result: result.text } : {}),
        ...(args.truncated || result?.truncated ? { truncated: true as const } : {}),
      };
    } else if (item.kind === "reference") {
      full = {
        kind: "reference",
        index: k,
        uri: item.uri,
        text: item.text,
        tokens: tokens(item.text),
      };
    } else {
      const capped = cap(item.text, budget);
      full = {
        ...(item.kind === "system" || item.kind === "card"
          ? { kind: item.kind, label: item.label }
          : { kind: item.kind }),
        index: k,
        text: capped.text,
        tokens: capped.totalTokens,
        ...(capped.truncated ? { truncated: true as const } : {}),
      } as HistoryItem;
    }
    const result: HistoryResult = {
      ref,
      view: "item",
      totalTurns: entries.length,
      ...(note ? { note } : {}),
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      turns: [historyTurn([full])],
    };
    return { output: result, metadata: { documentRevisions: uniqueDocuments(docs) } };
  }

  const docs: DocumentRevisionEvidence[] = [];
  const items: HistoryItem[] = described.map(({ index, turn: itemTurn, item }) => {
    if (item.kind === "tool") {
      const live = !isTerminalTurnStatus(itemTurn.status);
      const line = {
        ...callItem(item, live),
        index,
        ...(item.rawResult !== undefined ? { resultTokens: tokens(item.rawResult) } : {}),
      };
      budget -= tokens(JSON.stringify(line)) + 5;
      docs.push(...lineEvidence(item));
      return line;
    }
    if (item.kind === "reference") {
      const size = tokens(item.text);
      budget -= size + 5;
      return {
        kind: "reference" as const,
        index,
        uri: item.uri,
        text: item.text,
        tokens: size,
      };
    }
    const size = tokens(item.text);
    if (item.kind === "thinking" || budget < Math.min(size, ITEM_TOKENS)) {
      budget -= 20;
      return {
        ...(item.kind === "system" || item.kind === "card"
          ? { kind: item.kind, label: item.label }
          : { kind: item.kind }),
        index,
        tokens: size,
      } as HistoryItem;
    }
    const capped = cap(item.text, ITEM_TOKENS);
    budget -= capped.shownTokens + 10;
    return {
      ...(item.kind === "system" || item.kind === "card"
        ? { kind: item.kind, label: item.label }
        : { kind: item.kind }),
      index,
      text: capped.text,
      tokens: size,
      ...(capped.truncated
        ? {
            truncated: true as const,
            truncatedTokens: Math.max(1, size - capped.shownTokens),
          }
        : {}),
    } as HistoryItem;
  });
  const allReports = await reportsByTurn(repos, target);
  const saved = reportForSegments(segments, allReports);
  let report = saved ? reportView(saved) : undefined;
  if (report) {
    const capped = cap(report.content, Math.max(budget, 200));
    report = {
      ...report,
      content: `${capped.text}${capped.truncated ? "\n[report truncated at expansion limit]" : ""}`,
    };
  }
  const result: HistoryResult = {
    ref,
    view: "turn",
    totalTurns: entries.length,
    ...(note ? { note } : {}),
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    turns: [historyTurn(items, report)],
  };
  return { output: result, metadata: { documentRevisions: uniqueDocuments(docs) } };
}

export interface ProjectedHistoryTurn {
  ordinal: number;
  turn: Turn;
  role: "user" | "assistant" | "system";
  label: string;
  text: string;
  rendered: string;
}

export interface ConversationExcerpt {
  totalTurns: number;
  compactions: number[];
  turns: ProjectedHistoryTurn[];
}

/**
 * Projects the handoff exchange up to `cutoffTurnId` using the default page
 * projection without token cuts: the last triggering input whole plus the merged
 * cutoff assistant entry's last message whole (with its hidden-items summary line
 * for earlier messages/tools, or a `Tools:` line when there is no message at all).
 */
export async function readConversationExcerpt(input: {
  repos: ThreadRepositories;
  registry: ToolRegistry;
  thread: Thread;
  cutoffTurnId?: TurnId | null;
  refForHints?: string;
}): Promise<ConversationExcerpt> {
  return input.repos.readSnapshot(async () => {
    const { entries, owners } = await loadLineageEntries(input.repos, input.thread, {
      leafTurnIdOverride: input.cutoffTurnId ?? null,
    });
    const compactions = entries
      .filter((entry) => entry.kind === "compaction")
      .map((entry) => entry.ordinal);
    const cutoff = entries.at(-1);
    if (!cutoff) {
      return { totalTurns: entries.length, compactions, turns: [] };
    }

    const prev = entries.length >= 2 ? entries[entries.length - 2] : undefined;
    const selectedHeaders =
      prev &&
      prev.kind !== "compaction" &&
      (prev.role === "assistant") !== (cutoff.role === "assistant")
        ? [prev, cutoff]
        : [cutoff];

    const hydrated = await hydrateEntries(input.repos, selectedHeaders);
    const turns: ProjectedHistoryTurn[] = hydrated.map((entry) => {
      const built = buildPageTurn({
        entry,
        target: input.thread,
        owners,
        registry: input.registry,
        include: EMPTY_INCLUDE,
        reports: EMPTY_REPORTS,
        measure: UNBOUNDED_MEASURE,
      });
      return {
        ordinal: entry.header.ordinal,
        turn: entry.turn,
        role: built.historyTurn.role,
        label: built.historyTurn.label,
        text: renderPageTurnBody(built.historyTurn, input.refForHints).join("\n"),
        rendered: renderPageTurn(built.historyTurn, input.refForHints),
      };
    });

    return {
      totalTurns: entries.length,
      compactions,
      turns,
    };
  });
}
