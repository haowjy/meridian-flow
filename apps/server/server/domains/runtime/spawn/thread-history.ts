import type { DocumentRevisionEvidence } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { SavedExecutionReport } from "@meridian/contracts/spawn";
import {
  type Block,
  isTerminalTurnStatus,
  type Thread,
  type Turn,
} from "@meridian/contracts/threads";
import { estimateModelPartTokens, type TokenizerFamily } from "@meridian-flow/runtime/gateway";
import { z } from "zod";
import type { OwnerLookup } from "../../context/index.js";
import type {
  ConversationTurnSegment,
  ConversationWindowEntry,
  ThreadRepositories,
  TranscriptOwner,
} from "../../threads/index.js";
import {
  bakeAt,
  isTurnOnTranscript,
  readConversationWindow,
  searchConversationCandidates,
} from "../../threads/index.js";
import { withoutDocumentBody } from "../tools/document-text.js";
import type { ToolRegistry } from "../tools/types.js";
import { callLine, shortenCallArgs } from "./history-call-line.js";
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
  type CompactionSummaryView,
  type HiddenTurnCounts,
  type HistoryItem,
  type HistoryResult,
  type HistorySearchMatch,
  type HistoryToolCallEntry,
  type HistoryTurn,
  renderPageTurnBody,
  reportContent,
  type SavedReportView,
} from "./history-result.js";
import {
  handoffCutoffTurnId,
  resolveReadableThread,
  threadReadError,
} from "./resolve-readable-thread.js";

const INCLUDES = [
  "tools",
  "tool_results",
  "thinking",
  "system_messages",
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
        'Case-insensitive search across the full conversation (all compactions). Searches writer and final assistant messages by default; pass include: ["tools"] to also search tool calls and in-between messages. May combine with from/before/user_only.',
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
      .describe("Turn N with its neighbors (default 5 turns); turn N gets most of the page budget.")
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
        "Max turns per page (default 8, or 5 for around), or max matches when query is set (default 30).",
      )
      .optional(),
    user_only: z
      .boolean()
      .describe("Only user/writer messages, keeping their real 1-based turn numbers.")
      .optional(),
    tools: z
      .array(z.string().min(1))
      .min(1)
      .describe('List only matching tool calls in the window (tool names, or ["*"] for all).')
      .optional(),
    include: z
      .array(z.enum(INCLUDES))
      .describe(
        'Extra detail: "tools" (tool calls and in-between messages), "tool_results" (outputs), "thinking", "system_messages", "system_prompt", "timestamps".',
      )
      .optional(),
  })
  .strict();
export type ThreadHistoryInput = z.input<typeof ThreadHistoryInputSchema>;

const PAGE_TOKENS = 8000;
const PREVIEW_TOKENS = 500;
const PREVIEW_SHARE = 5000;
const PREVIEW_FLOOR = 120;
const FOCUS_FLOOR = 2500;
const ITEM_TOKENS = 2000;
const EXPAND_TOKENS = 16000;
const COMPACTION_SUMMARY_TOKENS = 600;
const SYSTEM_PROMPT_TOKENS = 4000;
const REPORT_LINES = 20;
const DEFAULT_PAGE_LIMIT = 8;
const DEFAULT_AROUND_LIMIT = 5;
const DEFAULT_SEARCH_LIMIT = 30;
const MAX_SEARCH_BATCHES = 10;
const SEARCH_SNIPPET_CHARS = 160;

function capper(tokenizer: TokenizerFamily) {
  const tokens = (value: string) =>
    estimateModelPartTokens({ type: "text", text: value }, tokenizer);
  const cap = (
    text: string,
    budget: number,
  ): { text: string; truncated: boolean; shownTokens: number; totalTokens: number } => {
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

type Tool = Extract<DescribedBlock, { kind: "tool" }>;
const toolState = (
  described: Tool,
  live: boolean,
): Extract<HistoryItem, { kind: "tool" }>["state"] =>
  described.isError ? "error" : described.open ? (live ? "running" : "cancelled") : "done";

const callItem = (described: Tool, live: boolean) => ({
  kind: "tool" as const,
  tool: described.tool,
  args: described.withheld ? null : shortenCallArgs(described.tool, described.args),
  state: toolState(described, live),
  ...(described.summary ? { summary: described.summary } : {}),
});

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

function shortToolTarget(described: Tool): string | undefined {
  if (!described.withheld) {
    const safeArgs = shortenCallArgs(
      described.tool,
      described.write ? withoutDocumentBody(described.args) : described.args,
    );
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

async function resolveLeafOverride(
  repos: ThreadRepositories,
  caller: Thread,
  target: Thread,
): Promise<TurnId | undefined> {
  const cutoffId = await handoffCutoffTurnId(caller, target, repos.turns);
  if (!cutoffId) return undefined;
  const stillActive = await isTurnOnTranscript(repos, target, cutoffId as TurnId);
  return stillActive ? undefined : (cutoffId as TurnId);
}

async function loadSystemPrompt(
  repos: ThreadRepositories,
  target: Thread,
  focusTurn: Turn | undefined,
  cap: ReturnType<typeof capper>["cap"],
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
  leafTurnIdOverride?: TurnId;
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
    const leafTurnIdOverride = await resolveLeafOverride(repos, caller, resolved.target);
    const projection: Projection = {
      repos,
      registry: input.registry,
      target: resolved.target,
      leafTurnIdOverride,
      include: new Set(input.input.include ?? []),
      tokenizer: input.tokenizer,
    };
    if (input.input.expand !== undefined) return expandHistory(projection, input.input.expand);
    if (input.input.query !== undefined) return searchHistory(projection, input.input);
    if (input.input.tools !== undefined) return readToolsPage(projection, input.input);
    return readHistoryPage(projection, input.input);
  });
}

function projectEntryBlocks(input: {
  segments: readonly ConversationTurnSegment[];
  registry: ToolRegistry;
}) {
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

function isEntrySettled(entry: ConversationWindowEntry): boolean {
  return entry.segments.every((segment) => isTerminalTurnStatus(segment.turn.status));
}

function projectCompactionSummary(input: {
  turn: Turn;
  blocks: readonly Block[];
  startOrdinal: number;
  expandFull: boolean;
  registry: ToolRegistry;
  cap: ReturnType<typeof capper>["cap"];
  tokens: ReturnType<typeof capper>["tokens"];
}): { view: CompactionSummaryView; usedTokens: number } {
  const { described } = projectEntryBlocks({
    segments: [{ turn: input.turn, blocks: [...input.blocks] }],
    registry: input.registry,
  });
  const text = described
    .flatMap(({ item }) => (item.kind === "message" ? [item.text] : []))
    .join("\n")
    .trim();
  if (input.expandFull) {
    return {
      view: { text, startOrdinal: input.startOrdinal },
      usedTokens: input.tokens(text),
    };
  }
  const capped = input.cap(text, COMPACTION_SUMMARY_TOKENS);
  return {
    view: {
      text: capped.text,
      startOrdinal: input.startOrdinal,
      ...(capped.truncated
        ? {
            truncated: true as const,
            truncatedTokens: Math.max(1, capped.totalTokens - capped.shownTokens),
          }
        : {}),
    },
    usedTokens: capped.shownTokens,
  };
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

type TurnBudget = {
  limit: number;
  isFocus: boolean;
  cap: ReturnType<typeof capper>["cap"];
  tokens: ReturnType<typeof capper>["tokens"];
};

function buildPageTurn(input: {
  entry: ConversationWindowEntry;
  target: Thread;
  owners: readonly TranscriptOwner[];
  registry: ToolRegistry;
  include: ReadonlySet<HistoryInclude>;
  reports: ReadonlyMap<string, SavedExecutionReport>;
  budget?: TurnBudget;
}): { historyTurn: HistoryTurn; usedTokens: number; docs: DocumentRevisionEvidence[] } {
  const { entry, target, owners, registry, include, reports, budget } = input;
  const { turn, segments, ordinal } = entry;
  const heading = describeTurn(turn);
  const showTools = include.has("tools") || include.has("tool_results");
  const showToolResults = include.has("tool_results");
  const { described } = projectEntryBlocks({ segments, registry });
  const lastMsgPos = lastAssistantMessagePosition(heading.role, described);

  const docs: DocumentRevisionEvidence[] = [];
  const toolCalls: Tool[] = [];
  const items: HistoryItem[] = [];
  let remaining = budget?.limit ?? Number.POSITIVE_INFINITY;
  let usedTokens = budget ? 10 : 0;
  let turnTruncatedTokens = 0;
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
      if (!include.has("thinking")) {
        hiddenThinking += 1;
        continue;
      }
      if (!budget) {
        items.push({ kind: "thinking", index, text: item.text, tokens: 0 });
        continue;
      }
      const fullTokens = budget.tokens(item.text);
      if (budget.isFocus) {
        const capped = budget.cap(item.text, Math.min(remaining, ITEM_TOKENS));
        remaining -= capped.shownTokens;
        usedTokens += capped.shownTokens;
        items.push({
          kind: "thinking",
          index,
          text: capped.text,
          tokens: fullTokens,
          ...(capped.truncated
            ? {
                truncated: true as const,
                truncatedTokens: Math.max(1, fullTokens - capped.shownTokens),
              }
            : {}),
        });
      } else {
        if (remaining <= 0) {
          turnTruncatedTokens += fullTokens;
          continue;
        }
        const capped = budget.cap(item.text, remaining);
        remaining -= capped.shownTokens;
        usedTokens += capped.shownTokens;
        if (capped.truncated) turnTruncatedTokens += Math.max(1, fullTokens - capped.shownTokens);
        items.push({ kind: "thinking", index, text: capped.text, tokens: fullTokens });
      }
      continue;
    }

    if (item.kind === "system") {
      if (!include.has("system_messages")) {
        hiddenSystem += 1;
        continue;
      }
      if (!budget) {
        items.push({ kind: "system", index, label: item.label, text: item.text, tokens: 0 });
        continue;
      }
      const fullTokens = budget.tokens(item.text);
      if (budget.isFocus) {
        const capped = budget.cap(item.text, Math.min(remaining, ITEM_TOKENS));
        remaining -= capped.shownTokens;
        usedTokens += capped.shownTokens;
        items.push({
          kind: "system",
          index,
          label: item.label,
          text: capped.text,
          tokens: fullTokens,
          ...(capped.truncated
            ? {
                truncated: true as const,
                truncatedTokens: Math.max(1, fullTokens - capped.shownTokens),
              }
            : {}),
        });
      } else {
        if (remaining <= 0) {
          turnTruncatedTokens += fullTokens;
          continue;
        }
        const capped = budget.cap(item.text, remaining);
        remaining -= capped.shownTokens;
        usedTokens += capped.shownTokens;
        if (capped.truncated) turnTruncatedTokens += Math.max(1, fullTokens - capped.shownTokens);
        items.push({
          kind: "system",
          index,
          label: item.label,
          text: capped.text,
          tokens: fullTokens,
        });
      }
      continue;
    }

    if (item.kind === "message") {
      if (heading.role === "assistant" && !showTools && pos !== lastMsgPos) {
        if (item.text.trim().length > 0) hiddenEarlierMessages += 1;
        continue;
      }
      if (!budget) {
        items.push({ kind: "message", index, text: item.text, tokens: 0 });
        continue;
      }
      const fullTokens = budget.tokens(item.text);
      if (budget.isFocus) {
        const capped = budget.cap(item.text, remaining);
        remaining -= capped.shownTokens;
        usedTokens += capped.shownTokens;
        items.push({
          kind: "message",
          index,
          text: capped.text,
          tokens: fullTokens,
          ...(capped.truncated
            ? {
                truncated: true as const,
                truncatedTokens: Math.max(1, fullTokens - capped.shownTokens),
              }
            : {}),
        });
      } else {
        if (remaining <= 0) {
          turnTruncatedTokens += fullTokens;
          continue;
        }
        const capped = budget.cap(item.text, remaining);
        remaining -= capped.shownTokens;
        usedTokens += capped.shownTokens;
        if (capped.truncated) turnTruncatedTokens += Math.max(1, fullTokens - capped.shownTokens);
        items.push({ kind: "message", index, text: capped.text, tokens: fullTokens });
      }
      continue;
    }

    // item.kind === "tool"
    toolCalls.push(item);
    if (!showTools) {
      hiddenToolCalls += 1;
      continue;
    }
    if (!showToolResults) {
      if (budget) usedTokens += 6;
      items.push({
        ...callItem(item, live),
        index,
        compact: true as const,
      });
      continue;
    }
    docs.push(...lineEvidence(item));
    const call = callItem(item, live);
    if (!budget) {
      items.push({
        ...call,
        index,
        ...(item.result !== undefined ? { result: item.result } : {}),
      });
      continue;
    }
    const callTokens = budget.tokens(callLine(call));
    remaining -= callTokens;
    usedTokens += callTokens;
    if (item.result !== undefined) {
      const fullResultTokens = budget.tokens(item.result);
      const resultBudget = budget.isFocus
        ? Math.min(Math.max(remaining, 0), ITEM_TOKENS)
        : Math.max(remaining, 0);
      const capped = budget.cap(item.result, resultBudget);
      remaining -= capped.shownTokens;
      usedTokens += capped.shownTokens;
      if (!budget.isFocus && capped.truncated) {
        turnTruncatedTokens += Math.max(1, fullResultTokens - capped.shownTokens);
      }
      items.push({
        ...call,
        index,
        result: capped.text,
        ...(budget.isFocus && capped.truncated
          ? {
              truncated: true as const,
              truncatedTokens: Math.max(1, fullResultTokens - capped.shownTokens),
            }
          : {}),
      });
    } else {
      items.push({ ...call, index });
    }
  }

  const saved = segments
    .map((segment) => reports.get(segment.turn.id))
    .filter((item): item is SavedExecutionReport => item !== undefined)
    .at(-1);
  const report = saved ? reportView(saved, REPORT_LINES) : undefined;
  if (report && budget) usedTokens += budget.tokens(report.content) + 20;

  const hasVisibleContent = items.some(
    (item) => item.kind !== "message" || Boolean(item.text?.trim()),
  );
  const toolsSummary =
    !showTools && !hasVisibleContent && !report && toolCalls.length > 0
      ? summarizeToolCalls(toolCalls)
      : undefined;
  if (toolsSummary && budget) usedTokens += budget.tokens(toolsSummary) + 12;

  const hidden: HiddenTurnCounts = {
    ...(hiddenEarlierMessages > 0 ? { earlierMessages: hiddenEarlierMessages } : {}),
    ...(hiddenToolCalls > 0 ? { toolCalls: hiddenToolCalls } : {}),
    ...(hiddenThinking > 0 ? { thinking: hiddenThinking } : {}),
    ...(hiddenSystem > 0 ? { system: hiddenSystem } : {}),
  };
  const hasHidden =
    hiddenEarlierMessages > 0 || hiddenToolCalls > 0 || hiddenThinking > 0 || hiddenSystem > 0;
  if (hasHidden && toolsSummary === undefined && budget) usedTokens += 12;

  const from = ownerRefFor(turn, target, owners);
  return {
    historyTurn: {
      ...(ordinal !== undefined ? { number: ordinal } : {}),
      role: heading.role,
      label: heading.label,
      ...(from ? { from } : {}),
      ...(include.has("timestamps") ? { at: historyTime(turn) } : {}),
      items,
      ...(toolsSummary !== undefined ? { toolsSummary } : {}),
      ...(hasHidden ? { hidden } : {}),
      ...(report ? { report } : {}),
      ...(turnTruncatedTokens > 0 ? { truncatedTokens: turnTruncatedTokens } : {}),
      ...(heading.cancelled ? { cancelled: true as const } : {}),
    },
    usedTokens,
    docs,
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

async function readToolsPage(p: Projection, input: ThreadHistoryInput) {
  const { repos, target } = p;
  const filter = parseToolFilter(input.tools);
  if (!filter || !input.tools) return readHistoryPage(p, input);
  const limit =
    input.limit ?? (input.around !== undefined ? DEFAULT_AROUND_LIMIT : DEFAULT_PAGE_LIMIT);
  const mode =
    input.around !== undefined
      ? ({ kind: "around", around: input.around, limit } as const)
      : input.from !== undefined
        ? ({ kind: "from", from: input.from, before: input.before, limit } as const)
        : input.before !== undefined
          ? ({ kind: "before", before: input.before, limit } as const)
          : ({ kind: "tail", limit } as const);

  const window = await readConversationWindow(repos, target, {
    mode,
    leafTurnIdOverride: p.leafTurnIdOverride,
    userOnly: false,
    includeSystemMessages: false,
  });

  const convEntries = window.entries.filter((entry) => entry.ordinal !== undefined);
  const firstConv = convEntries[0];
  const lastConv = convEntries.at(-1);

  const calls: HistoryToolCallEntry[] = [];
  for (const entry of convEntries) {
    if (entry.ordinal === undefined) continue;
    const { described } = projectEntryBlocks({ segments: entry.segments, registry: p.registry });
    for (const { index, turn: itemTurn, item } of described) {
      if (item.kind !== "tool" || !matchesToolFilter(filter, item.tool)) continue;
      const targetLabel = shortToolTarget(item);
      const live = !isTerminalTurnStatus(itemTurn.status);
      calls.push({
        turn: entry.ordinal,
        index,
        tool: item.tool,
        ...(targetLabel ? { target: targetLabel } : {}),
        state: toolState(item, live),
        ...(item.summary ? { summary: item.summary } : {}),
      });
    }
  }

  const ref = target.ref as string;
  const navBase: Pick<ThreadHistoryInput, "ref" | "tools"> = {
    ref,
    tools: input.tools,
  };
  let note: string | undefined;
  if (window.clamped) {
    const requested = mode.kind === "from" ? mode.from : mode.kind === "around" ? mode.around : 0;
    note = `requested turn ${requested} > ${window.totalTurns}; showing last turns`;
  }

  const result: HistoryResult = {
    ref,
    view: "tools",
    tools: input.tools,
    totalTurns: window.totalTurns,
    ...(firstConv?.ordinal !== undefined ? { windowStart: firstConv.ordinal } : {}),
    ...(lastConv?.ordinal !== undefined ? { windowEnd: lastConv.ordinal } : {}),
    ...(note ? { note } : {}),
    calls,
    ...(window.hasEarlier && firstConv?.ordinal !== undefined
      ? { earlier: { ...navBase, before: firstConv.ordinal } }
      : {}),
    ...(window.hasLater && lastConv?.ordinal !== undefined
      ? { later: { ...navBase, from: lastConv.ordinal + 1 } }
      : {}),
  };
  return { output: result, metadata: { documentRevisions: [] } };
}

async function readHistoryPage(p: Projection, input: ThreadHistoryInput) {
  const { repos, target, include } = p;
  const { tokens, cap } = capper(p.tokenizer);
  const userOnly = input.user_only === true;
  const limit =
    input.limit ?? (input.around !== undefined ? DEFAULT_AROUND_LIMIT : DEFAULT_PAGE_LIMIT);

  const mode =
    input.around !== undefined
      ? ({ kind: "around", around: input.around, limit } as const)
      : input.from !== undefined
        ? ({ kind: "from", from: input.from, before: input.before, limit } as const)
        : input.before !== undefined
          ? ({ kind: "before", before: input.before, limit } as const)
          : ({ kind: "tail", limit } as const);

  const [window, reports] = await Promise.all([
    readConversationWindow(repos, target, {
      mode,
      leafTurnIdOverride: p.leafTurnIdOverride,
      userOnly,
      includeSystemMessages: include.has("system_messages"),
    }),
    reportsByTurn(repos, target),
  ]);

  const convEntries = window.entries.filter((entry) => entry.ordinal !== undefined);
  const firstConv = convEntries[0];
  const lastConv = convEntries.at(-1);

  let focusOrdinal: number | undefined;
  if (convEntries.length > 0) {
    if (mode.kind === "around" && !window.clamped) {
      let best = convEntries[0];
      for (const entry of convEntries) {
        if (
          Math.abs((entry.ordinal ?? 0) - mode.around) <
          Math.abs((best?.ordinal ?? 0) - mode.around)
        ) {
          best = entry;
        }
      }
      focusOrdinal = best?.ordinal;
    } else if (mode.kind === "from" && !window.clamped) {
      focusOrdinal = firstConv?.ordinal;
    } else {
      focusOrdinal = lastConv?.ordinal;
    }
  }

  const systemPromptFocusTurn =
    mode.kind === "around" && !window.clamped
      ? convEntries.find((entry) => entry.ordinal === focusOrdinal)?.turn
      : lastConv?.turn;
  const systemPrompt = include.has("system_prompt")
    ? await loadSystemPrompt(repos, target, systemPromptFocusTurn, cap)
    : undefined;

  const settledEntries = window.entries.filter(isEntrySettled);
  const liveEntries = window.entries.filter((entry) => !isEntrySettled(entry));

  const windowSize = settledEntries.length;
  const previewBudget =
    windowSize > 11
      ? Math.max(PREVIEW_FLOOR, Math.floor(PREVIEW_SHARE / (windowSize - 1)))
      : PREVIEW_TOKENS;

  const pendingCompactions = window.windowCompactions.map((c) => {
    const projected = projectCompactionSummary({
      turn: c.turn,
      blocks: c.blocks,
      startOrdinal: c.startOrdinal,
      expandFull: mode.kind === "from" && mode.from === c.startOrdinal,
      registry: p.registry,
      cap,
      tokens,
    });
    return {
      startOrdinal: c.startOrdinal,
      position: c.turn.position,
      ...projected,
    };
  });

  const builtByTurnId = new Map<
    string,
    { historyTurn: HistoryTurn; usedTokens: number; docs: DocumentRevisionEvidence[] }
  >();
  let previewsUsed =
    (systemPrompt ? tokens(systemPrompt) : 0) +
    pendingCompactions.reduce((sum, c) => sum + c.usedTokens, 0);

  // Project non-focus settled turns first so the focus turn receives the remaining page budget.
  for (const entry of settledEntries) {
    if (entry.ordinal !== undefined && entry.ordinal === focusOrdinal) continue;
    const built = buildPageTurn({
      entry,
      target,
      owners: window.owners,
      registry: p.registry,
      include,
      reports,
      budget: { limit: previewBudget, isFocus: false, cap, tokens },
    });
    builtByTurnId.set(entry.turn.id, built);
    previewsUsed += built.usedTokens;
  }

  const focusBudget = Math.min(PAGE_TOKENS, Math.max(PAGE_TOKENS - previewsUsed, FOCUS_FLOOR));
  for (const entry of settledEntries) {
    if (entry.ordinal === undefined || entry.ordinal !== focusOrdinal) continue;
    const built = buildPageTurn({
      entry,
      target,
      owners: window.owners,
      registry: p.registry,
      include,
      reports,
      budget: { limit: focusBudget, isFocus: true, cap, tokens },
    });
    builtByTurnId.set(entry.turn.id, built);
  }

  const documents: DocumentRevisionEvidence[] = [];
  const settled: HistoryTurn[] = [];
  let compactionIdx = 0;

  for (const entry of settledEntries) {
    const built = builtByTurnId.get(entry.turn.id);
    if (!built) continue;
    documents.push(...built.docs);
    const compactionsBefore: CompactionSummaryView[] = [];
    const entryStartPos = entry.segments[0]?.turn.position ?? entry.turn.position;
    for (
      let nextCompaction = pendingCompactions[compactionIdx];
      nextCompaction && nextCompaction.position < entryStartPos;
      compactionIdx += 1, nextCompaction = pendingCompactions[compactionIdx]
    ) {
      compactionsBefore.push(nextCompaction.view);
    }
    settled.push({
      ...built.historyTurn,
      ...(compactionsBefore.length > 0 ? { compactionsBefore } : {}),
    });
  }

  const trailingCompactions = pendingCompactions.slice(compactionIdx).map((c) => c.view);

  const inProgress: HistoryTurn[] = [];
  for (const entry of liveEntries) {
    const built = buildPageTurn({
      entry,
      target,
      owners: window.owners,
      registry: p.registry,
      include,
      reports,
      budget: { limit: focusBudget, isFocus: true, cap, tokens },
    });
    documents.push(...built.docs);
    inProgress.push(built.historyTurn);
  }

  const ref = target.ref as string;
  const navBase: Pick<ThreadHistoryInput, "ref" | "user_only" | "include"> = {
    ref,
    ...(userOnly ? { user_only: true } : {}),
    ...(input.include !== undefined && input.include.length > 0 ? { include: input.include } : {}),
  };

  let note: string | undefined;
  if (window.clamped) {
    const requested = mode.kind === "from" ? mode.from : mode.kind === "around" ? mode.around : 0;
    note = `requested turn ${requested} > ${window.totalTurns}; showing last turns`;
  }

  const result: HistoryResult = {
    ref,
    view: "page",
    totalTurns: window.totalTurns,
    ...(firstConv?.ordinal !== undefined ? { windowStart: firstConv.ordinal } : {}),
    ...(lastConv?.ordinal !== undefined ? { windowEnd: lastConv.ordinal } : {}),
    compactions: window.compactions.map((c) => c.startOrdinal),
    ...(userOnly ? { userOnly: true as const } : {}),
    ...(note ? { note } : {}),
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    turns: settled,
    ...(trailingCompactions.length > 0 ? { trailingCompactions } : {}),
    inProgress,
    ...(window.hasEarlier && firstConv?.ordinal !== undefined
      ? { earlier: { ...navBase, before: firstConv.ordinal } }
      : {}),
    ...(window.hasLater && lastConv?.ordinal !== undefined
      ? { later: { ...navBase, from: lastConv.ordinal + 1 } }
      : {}),
  };
  return { output: result, metadata: { documentRevisions: uniqueDocuments(documents) } };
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

async function searchHistory(p: Projection, input: ThreadHistoryInput) {
  const { repos, target, include } = p;
  const query = input.query ?? "";
  const queryLower = query.toLowerCase();
  const limit = input.limit ?? DEFAULT_SEARCH_LIMIT;
  const toolFilter = parseToolFilter(input.tools);
  const userOnly = toolFilter ? false : input.user_only === true;
  const showTools = toolFilter !== null || include.has("tools") || include.has("tool_results");
  const showToolResults = include.has("tool_results");

  const blockTypes = toolFilter ? ["tool_use"] : ["text", "custom", "media"];
  if (!toolFilter && showTools) blockTypes.push("tool_use");
  if (showToolResults) blockTypes.push("tool_result");
  if (!toolFilter && include.has("thinking")) blockTypes.push("reasoning", "thinking");

  const matches: HistorySearchMatch[] = [];
  const documents: DocumentRevisionEvidence[] = [];
  let hasMore = false;
  let scanCapped = false;
  let afterOrdinal: number | undefined;
  const batchSize = Math.max(limit * 3, 60);

  for (let batch = 0; batch < MAX_SEARCH_BATCHES; batch += 1) {
    const isLastBatch = batch === MAX_SEARCH_BATCHES - 1;
    const { candidates, owners } = await searchConversationCandidates(repos, target, {
      query,
      blockTypes,
      leafTurnIdOverride: p.leafTurnIdOverride,
      userOnly,
      from: input.from,
      before: input.before,
      afterOrdinal,
      limit: isLastBatch ? batchSize + 1 : batchSize,
    });
    if (candidates.length === 0) break;

    const hasMoreCandidates = isLastBatch && candidates.length > batchSize;
    const page = hasMoreCandidates ? candidates.slice(0, batchSize) : candidates;

    for (const candidate of page) {
      afterOrdinal = candidate.ordinal;
      const { turn, segments, ordinal } = candidate;
      const heading = describeTurn(turn);
      const { described } = projectEntryBlocks({ segments, registry: p.registry });
      const lastMsgPos = lastAssistantMessagePosition(heading.role, described);
      const parts: string[] = [];
      const candidateDocs: DocumentRevisionEvidence[] = [];

      for (let pos = 0; pos < described.length; pos += 1) {
        const entryItem = described[pos];
        if (!entryItem) continue;
        const { turn: itemTurn, item } = entryItem;
        const live = !isTerminalTurnStatus(itemTurn.status);
        if (toolFilter) {
          if (item.kind !== "tool" || !matchesToolFilter(toolFilter, item.tool)) continue;
          const safeArgs = item.withheld
            ? null
            : shortenCallArgs(item.tool, item.write ? withoutDocumentBody(item.args) : item.args);
          parts.push(callLine({ ...callItem(item, live), args: safeArgs }));
          if (showToolResults && item.result !== undefined) {
            parts.push(item.result);
            candidateDocs.push(...lineEvidence(item));
          }
          continue;
        }
        if (item.kind === "message") {
          if (heading.role === "assistant" && !showTools && pos !== lastMsgPos) continue;
          parts.push(item.text);
        } else if (item.kind === "thinking" && include.has("thinking")) {
          parts.push(item.text);
        } else if (item.kind === "system" && include.has("system_messages")) {
          parts.push(item.text);
        } else if (item.kind === "tool" && showTools) {
          const safeArgs = item.withheld
            ? null
            : shortenCallArgs(item.tool, item.write ? withoutDocumentBody(item.args) : item.args);
          parts.push(callLine({ ...callItem(item, live), args: safeArgs }));
          if (showToolResults && item.result !== undefined) {
            parts.push(item.result);
            candidateDocs.push(...lineEvidence(item));
          }
        }
      }

      const snippet = extractSnippet(parts.join("\n"), queryLower);
      if (snippet === null) continue;

      if (matches.length >= limit) {
        hasMore = true;
        break;
      }
      const from = ownerRefFor(turn, target, owners);
      matches.push({
        number: ordinal,
        label: heading.label,
        ...(from ? { from } : {}),
        ...(include.has("timestamps") ? { at: historyTime(turn) } : {}),
        snippet,
      });
      documents.push(...candidateDocs);
    }

    if (hasMore || candidates.length < batchSize) break;
    if (hasMoreCandidates) scanCapped = true;
  }

  const scanStoppedAt =
    scanCapped &&
    afterOrdinal !== undefined &&
    (input.before === undefined || afterOrdinal + 1 < input.before)
      ? afterOrdinal
      : undefined;
  const continueSearch: ThreadHistoryInput | undefined =
    scanStoppedAt !== undefined
      ? {
          ref: target.ref as string,
          query,
          from: scanStoppedAt + 1,
          ...(input.before !== undefined ? { before: input.before } : {}),
          ...(userOnly ? { user_only: true } : {}),
          ...(input.tools !== undefined && input.tools.length > 0 ? { tools: input.tools } : {}),
          ...(input.include !== undefined && input.include.length > 0
            ? { include: input.include }
            : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        }
      : undefined;

  const result: HistoryResult = {
    ref: target.ref as string,
    view: "search",
    query,
    matches,
    hasMore,
    ...(scanStoppedAt !== undefined ? { scanStoppedAt, continueSearch } : {}),
  };
  return { output: result, metadata: { documentRevisions: uniqueDocuments(documents) } };
}

async function expandHistory(p: Projection, expand: number | string) {
  const { repos, target } = p;
  const { tokens, cap } = capper(p.tokenizer);
  const [turnPart, itemPart] = String(expand).split(".");
  const number = Number(turnPart);
  if (!Number.isSafeInteger(number) || number < 1)
    return threadReadError("item_not_found", "Invalid item handle");

  const window = await readConversationWindow(repos, target, {
    mode: { kind: "ordinal", ordinal: number },
    leafTurnIdOverride: p.leafTurnIdOverride,
  });
  const found = window.entries[0];
  if (!found) return threadReadError("item_not_found", `Turn ${number} not found in ${target.ref}`);

  const { turn, segments } = found;
  const heading = describeTurn(turn);
  const { described } = projectEntryBlocks({ segments, registry: p.registry });
  const ownerRef = ownerRefFor(turn, target, window.owners);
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
    } else {
      const capped = cap(item.text, budget);
      full = {
        ...(item.kind === "system" ? { kind: "system", label: item.label } : { kind: item.kind }),
        index: k,
        text: capped.text,
        tokens: capped.totalTokens,
        ...(capped.truncated ? { truncated: true as const } : {}),
      } as HistoryItem;
    }
    const result: HistoryResult = {
      ref,
      view: "item",
      totalTurns: window.totalTurns,
      ...(systemPrompt !== undefined ? { systemPrompt } : {}),
      turns: [historyTurn([full])],
      inProgress: [],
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
    const size = tokens(item.text);
    if (item.kind === "thinking" || budget < Math.min(size, ITEM_TOKENS)) {
      budget -= 20;
      return {
        ...(item.kind === "system" ? { kind: "system", label: item.label } : { kind: item.kind }),
        index,
        tokens: size,
      } as HistoryItem;
    }
    const capped = cap(item.text, ITEM_TOKENS);
    budget -= capped.shownTokens + 10;
    return {
      ...(item.kind === "system" ? { kind: "system", label: item.label } : { kind: item.kind }),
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
  const saved = segments
    .map((segment) => allReports.get(segment.turn.id))
    .filter((item): item is SavedExecutionReport => item !== undefined)
    .at(-1);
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
    totalTurns: window.totalTurns,
    ...(systemPrompt !== undefined ? { systemPrompt } : {}),
    turns: [historyTurn(items, report)],
    inProgress: [],
  };
  return { output: result, metadata: { documentRevisions: uniqueDocuments(docs) } };
}

export interface ProjectedHistoryTurn {
  ordinal: number;
  turn: Turn;
  role: "user" | "assistant" | "system";
  label: string;
  text: string;
}

export interface ConversationExcerpt {
  totalTurns: number;
  compactionCount: number;
  turns: ProjectedHistoryTurn[];
}

/**
 * Projects the handoff exchange up to `cutoffTurnId` in full using the default page
 * projection without token truncation: the last user turn whole plus the cutoff
 * assistant turn's last message block whole (leaving out earlier messages, thinking,
 * tool calls, and earlier assistant turns of the same reply). Only a turn with no
 * message at all renders a `Tools:` line.
 */
export async function readConversationExcerpt(input: {
  repos: ThreadRepositories;
  registry: ToolRegistry;
  thread: Thread;
  cutoffTurnId?: TurnId | null;
  limit?: number;
  refForHints?: string;
}): Promise<ConversationExcerpt> {
  return input.repos.readSnapshot(async () => {
    const window = await readConversationWindow(input.repos, input.thread, {
      mode: { kind: "tail", limit: input.limit ?? 2 },
      leafTurnIdOverride: input.cutoffTurnId,
    });

    const convEntries = window.entries.filter((entry) => entry.ordinal !== undefined);
    const cutoff = convEntries.at(-1);
    if (!cutoff || cutoff.ordinal === undefined) {
      return {
        totalTurns: window.totalTurns,
        compactionCount: window.compactions.length,
        turns: [],
      };
    }

    const prev = convEntries.length >= 2 ? convEntries[convEntries.length - 2] : undefined;
    const cutoffIsAssistant = describeTurn(cutoff.turn).role === "assistant";
    const selected =
      prev && (describeTurn(prev.turn).role === "assistant") !== cutoffIsAssistant
        ? [prev, cutoff]
        : [cutoff];

    const turns: ProjectedHistoryTurn[] = [];
    for (const entry of selected) {
      if (entry.ordinal === undefined) continue;
      const built = buildPageTurn({
        entry,
        target: input.thread,
        owners: window.owners,
        registry: input.registry,
        include: EMPTY_INCLUDE,
        reports: EMPTY_REPORTS,
      });
      turns.push({
        ordinal: entry.ordinal,
        turn: entry.turn,
        role: built.historyTurn.role,
        label: built.historyTurn.label,
        text: renderPageTurnBody(built.historyTurn, input.refForHints).join("\n"),
      });
    }

    return {
      totalTurns: window.totalTurns,
      compactionCount: window.compactions.length,
      turns,
    };
  });
}
