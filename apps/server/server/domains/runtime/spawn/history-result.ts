import type { ArtifactRef } from "@meridian/contracts/artifacts";
import type { ExecutionReportSource, SavedOutcome } from "@meridian/contracts/spawn";
import type { JsonObject, JsonValue } from "@meridian/contracts/threads";
import { renderRefusal } from "../tools/refusal.js";
import { callLine } from "./history-call-line.js";
import type { ThreadHistoryInput } from "./thread-history.js";

export interface SavedReportView {
  outcome: SavedOutcome;
  source: ExecutionReportSource;
  reason: string | null;
  partial: boolean;
  content: string;
  truncated?: true;
}

export type HistoryItem =
  | {
      kind: "message";
      index?: number;
      text?: string;
      tokens: number;
      truncated?: true;
      truncatedTokens?: number;
    }
  | {
      kind: "reference";
      index?: number;
      uri: string;
      text?: string;
      tokens: number;
      truncated?: true;
      truncatedTokens?: number;
    }
  | {
      kind: "thinking";
      index?: number;
      text?: string;
      tokens: number;
      truncated?: true;
      truncatedTokens?: number;
    }
  | {
      kind: "system";
      index?: number;
      label: string;
      text?: string;
      tokens: number;
      truncated?: true;
      truncatedTokens?: number;
    }
  | {
      kind: "card";
      index?: number;
      label: string;
      text?: string;
      tokens: number;
      truncated?: true;
      truncatedTokens?: number;
    }
  | {
      kind: "tool";
      index?: number;
      tool: string;
      target?: string;
      args: JsonObject | null;
      state: "done" | "error" | "cancelled" | "running";
      compact?: true;
      summary?: string;
      resultTokens?: number;
      fullArgs?: string;
      result?: string;
      truncated?: true;
      truncatedTokens?: number;
    };

export interface HiddenTurnCounts {
  earlierMessages?: number;
  toolCalls?: number;
  thinking?: number;
  system?: number;
}

export interface HistoryTurn {
  number: number;
  role: "user" | "assistant" | "system";
  label: string;
  from?: string;
  at?: string;
  items: HistoryItem[];
  attachments?: string[];
  toolsSummary?: string;
  hidden?: HiddenTurnCounts;
  report?: SavedReportView;
  cancelled?: true;
}

export interface HistorySearchMatch {
  number: number;
  itemIndex?: number;
  label: string;
  from?: string;
  at?: string;
  snippet: string;
}

export interface HistoryToolCallEntry {
  turn: number;
  index: number;
  tool: string;
  target?: string;
  state: "done" | "error" | "cancelled" | "running";
  summary?: string;
}

export type HistoryPageOptions = Pick<ThreadHistoryInput, "user_only" | "include">;
export type HistorySearchScope = "messages" | "user" | "messages_and_tools" | "tools";

export type HistoryResult =
  | {
      ref: string;
      view: "page";
      totalTurns: number;
      windowStart?: number;
      windowEnd?: number;
      compactions: number[];
      options?: HistoryPageOptions;
      note?: string;
      systemPrompt?: string;
      turns: HistoryTurn[];
      inProgress: HistoryTurn[];
      earlier?: ThreadHistoryInput;
      later?: ThreadHistoryInput;
    }
  | {
      ref: string;
      view: "tools";
      tools: string[];
      totalTurns: number;
      windowStart?: number;
      windowEnd?: number;
      note?: string;
      calls: HistoryToolCallEntry[];
      earlier?: ThreadHistoryInput;
      later?: ThreadHistoryInput;
    }
  | {
      ref: string;
      view: "turn" | "item";
      totalTurns: number;
      note?: string;
      systemPrompt?: string;
      turns: HistoryTurn[];
    }
  | {
      ref: string;
      view: "search";
      query: string;
      scope: HistorySearchScope;
      matches: HistorySearchMatch[];
      hasMore: boolean;
    };

const call = (input: ThreadHistoryInput) => `thread_history(${JSON.stringify(input)})`;
const formatNumber = (value: number) => value.toLocaleString("en-US");
const formatTokens = (tokens: number) => `${formatNumber(tokens)} tokens`;

function itemTruncation(result: { ref: string }, turn: HistoryTurn, item: HistoryItem): string {
  if (!item.truncated) return "";
  const extra =
    item.truncatedTokens !== undefined ? `+${formatNumber(item.truncatedTokens)} tokens` : null;
  if (item.index !== undefined) {
    const expandCall = call({ ref: result.ref, expand: `${turn.number}.${item.index}` });
    return extra ? `\n[${extra}: ${expandCall}]` : `\n(truncated: ${expandCall})`;
  }
  return extra ? `\n[${extra} truncated]` : "\n(truncated)";
}

function sized(line: string, tokens: number | undefined) {
  return tokens === undefined ? line : `${line} (${formatTokens(tokens)})`;
}

function itemLabel(item: HistoryItem) {
  return item.kind === "system" || item.kind === "card"
    ? item.label
    : item.kind === "reference"
      ? "attached"
      : item.kind === "thinking"
        ? "thinking"
        : "message";
}

function compactToolBadge(turn: HistoryTurn, item: Extract<HistoryItem, { kind: "tool" }>): string {
  const key = item.index !== undefined ? `${turn.number}.${item.index} ` : "";
  const suffix =
    item.state === "error"
      ? " (failed)"
      : item.state === "running"
        ? " (running)"
        : item.state === "cancelled"
          ? " (cancelled)"
          : "";
  return `${key}${item.tool}${suffix}`;
}

function pageItem(result: { ref: string }, turn: HistoryTurn, item: HistoryItem): string {
  const truncated = itemTruncation(result, turn, item);
  switch (item.kind) {
    case "message":
      return `${item.text ?? ""}${truncated}`;
    case "reference":
      return `Attached: ${item.text ?? item.uri}`;
    case "thinking":
      return `Thinking:\n${item.text ?? ""}${truncated}`;
    case "system":
    case "card":
      return `${item.label}${item.text ? `\n${item.text}` : ""}${truncated}`;
    case "tool":
      if (item.compact) return compactToolBadge(turn, item);
      return (
        [callLine(item), ...(item.result !== undefined ? [item.result] : [])].join("\n") + truncated
      );
  }
}

function renderPageItems(result: { ref: string }, turn: HistoryTurn): string[] {
  const lines: string[] = [];
  let compactBatch: string[] = [];
  const flushCompact = () => {
    if (compactBatch.length > 0) {
      lines.push(compactBatch.join(" · "));
      compactBatch = [];
    }
  };
  for (const item of turn.items) {
    if (item.kind === "tool" && item.compact) {
      compactBatch.push(compactToolBadge(turn, item));
      continue;
    }
    flushCompact();
    lines.push(pageItem(result, turn, item));
  }
  flushCompact();
  return lines;
}

function turnItem(result: { ref: string }, turn: HistoryTurn, item: HistoryItem) {
  const key = `${turn.number}.${item.index}`;
  if (item.kind === "tool") return `${key} ${sized(callLine(item), item.resultTokens)}`;
  if (item.kind === "reference") return `${key} attached ${item.text ?? item.uri}`;
  if (item.text === undefined) return `${key} ${sized(itemLabel(item), item.tokens)}`;
  const truncated = itemTruncation(result, turn, item);
  const head = item.kind === "message" ? `${key} ` : `${key} ${itemLabel(item)}\n`;
  return `${head}${item.text}${truncated}`;
}

function singleItem(turn: HistoryTurn, item: HistoryItem) {
  const key = `${turn.number}.${item.index}`;
  const truncated = item.truncated ? "\n[item truncated at expansion limit]" : "";
  if (item.kind === "tool")
    return (
      [
        `${key} ${callLine(item)}`,
        ...(item.fullArgs !== undefined ? [item.fullArgs] : []),
        ...(item.result !== undefined ? [item.result] : []),
      ].join("\n") + truncated
    );
  return `${key} ${itemLabel(item)}\n${item.text ?? ""}${truncated}`;
}

export function reportContent(
  summary: string,
  payload?: JsonValue | null,
  artifacts?: readonly ArtifactRef[] | null,
): string {
  return [
    summary,
    ...(payload !== undefined && payload !== null ? [`payload: ${JSON.stringify(payload)}`] : []),
    ...(artifacts ?? []).map(
      (artifact) =>
        `artifact: ${"uri" in artifact ? artifact.uri : artifact.url}${"label" in artifact && artifact.label ? ` (${artifact.label})` : ""}`,
    ),
  ]
    .filter(Boolean)
    .join("\n");
}

export function renderReportBlock(report: SavedReportView, truncated?: string): string {
  const outcome = report.outcome === "succeeded" ? "completed" : report.outcome;
  const source = report.source === "return_result" ? "" : `, ${report.source}`;
  const notes = [
    ...(report.partial && report.outcome === "succeeded" ? ["partial"] : []),
    ...(report.reason ? [`reason: ${report.reason}`] : []),
  ];
  return [
    `Report (${outcome}${source})`,
    ...(notes.length ? [notes.join("; ")] : []),
    ...(report.content ? [report.content] : []),
    ...(truncated ? [truncated] : []),
  ].join("\n");
}

function reportBlock(result: { ref: string }, turn: HistoryTurn, report: SavedReportView) {
  return renderReportBlock(
    report,
    report.truncated
      ? `(report truncated: ${call({ ref: result.ref, expand: turn.number })})`
      : undefined,
  );
}

function formatHiddenSummary(hidden: HiddenTurnCounts): string | null {
  const parts: string[] = [];
  if (hidden.earlierMessages) {
    parts.push(
      hidden.earlierMessages === 1
        ? "1 earlier message"
        : `${hidden.earlierMessages} earlier messages`,
    );
  }
  if (hidden.toolCalls) {
    parts.push(hidden.toolCalls === 1 ? "1 tool call" : `${hidden.toolCalls} tool calls`);
  }
  if (hidden.thinking) {
    parts.push(hidden.thinking === 1 ? "thinking" : `${hidden.thinking} thinking blocks`);
  }
  if (hidden.system) {
    parts.push(hidden.system === 1 ? "1 injected message" : `${hidden.system} injected messages`);
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

export function renderPageTurnBody(turn: HistoryTurn, ref?: string): string[] {
  const items = renderPageItems({ ref: ref ?? "" }, turn);
  const attachedLine =
    turn.attachments && turn.attachments.length > 0
      ? [`Attached: ${turn.attachments.join(", ")}`]
      : [];
  const toolsSummary =
    turn.toolsSummary !== undefined && ref !== undefined
      ? [`Tools: ${turn.toolsSummary} (expand: ${call({ ref, expand: turn.number })})`]
      : turn.toolsSummary !== undefined
        ? [`Tools: ${turn.toolsSummary}`]
        : [];
  const hiddenText =
    turn.toolsSummary === undefined && turn.hidden ? formatHiddenSummary(turn.hidden) : null;
  const hiddenLine =
    hiddenText !== null
      ? [
          ref !== undefined
            ? `Hidden: ${hiddenText} (expand: ${call({ ref, expand: turn.number })})`
            : `Hidden: ${hiddenText}`,
        ]
      : [];
  const cancelled = turn.cancelled ? ["cancelled"] : [];
  return [
    ...items,
    ...attachedLine,
    ...toolsSummary,
    ...hiddenLine,
    ...cancelled,
    ...(turn.report ? [reportBlock({ ref: ref ?? "" }, turn, turn.report)] : []),
  ];
}

export function renderPageTurn(turn: HistoryTurn, ref?: string): string {
  const heading = `[${turn.number}] ${turn.label}${turn.from ? ` (from ${turn.from})` : ""}${turn.at ? `  ${turn.at}` : ""}`;
  return [heading, ...renderPageTurnBody(turn, ref)].join("\n");
}

function renderTurn(
  result: Extract<HistoryResult, { view: "page" | "turn" | "item" }>,
  turn: HistoryTurn,
): string {
  if (result.view === "page") {
    return renderPageTurn(turn, result.ref);
  }
  const heading = `[${turn.number}] ${turn.label}${turn.from ? ` (from ${turn.from})` : ""}${turn.at ? `  ${turn.at}` : ""}`;
  const items = turn.items.map((item) =>
    result.view === "turn" ? turnItem(result, turn, item) : singleItem(turn, item),
  );
  const cancelled = turn.cancelled ? ["cancelled"] : [];
  return [
    heading,
    ...items,
    ...cancelled,
    ...(turn.report ? [reportBlock(result, turn, turn.report)] : []),
  ].join("\n");
}

function searchScopeLabel(scope: HistorySearchScope): string {
  switch (scope) {
    case "user":
      return "writer messages";
    case "tools":
      return "tool calls";
    case "messages_and_tools":
      return "writer and AI messages and tool calls";
    case "messages":
      return "writer and AI messages";
  }
}

function renderSearchResult(result: Extract<HistoryResult, { view: "search" }>): string {
  const matchCount = `${result.matches.length} ${result.matches.length === 1 ? "match" : "matches"}`;
  const countText = result.hasMore
    ? `showing first ${result.matches.length} matches (more exist; narrow query or pass from/before)`
    : result.matches.length === 0
      ? `0 matches in ${searchScopeLabel(result.scope)} (chapter text is not searched; read the chapter directly)`
      : matchCount;
  const blocks = [`Search ${JSON.stringify(result.query)} in ${result.ref} — ${countText}`];
  for (const match of result.matches) {
    const meta = `${match.from ? ` (from ${match.from})` : ""}${match.at ? `  ${match.at}` : ""}`;
    const where = match.itemIndex !== undefined ? ` (item ${match.number}.${match.itemIndex})` : "";
    const openCall =
      match.itemIndex !== undefined
        ? call({ ref: result.ref, expand: `${match.number}.${match.itemIndex}` })
        : call({ ref: result.ref, around: match.number });
    blocks.push(
      `[${match.number}] ${match.label}${meta}${where}: ${match.snippet}\n  Open: ${openCall}`,
    );
  }
  return blocks.join("\n\n");
}

function renderPageHeader(result: Extract<HistoryResult, { view: "page" }>): string {
  const parts = [
    `Conversation ${result.ref}`,
    `${result.totalTurns} ${result.totalTurns === 1 ? "turn" : "turns"}`,
  ];
  if (result.windowStart !== undefined && result.windowEnd !== undefined) {
    parts.push(
      result.windowStart === result.windowEnd
        ? `showing ${result.windowStart}`
        : `showing ${result.windowStart}–${result.windowEnd}`,
    );
  }
  if (result.options?.user_only) parts.push("user messages only");
  let header = parts.join(" · ");
  if (result.note) header += ` (${result.note})`;
  if (result.compactions.length > 0) {
    header += `\nCompactions: ${result.compactions.map((n) => `[${n}]`).join(" · ")}`;
  }
  return header;
}

export function formatToolCallSummary(item: {
  tool: string;
  target?: string;
  state: "done" | "error" | "cancelled" | "running";
  summary?: string;
}): string {
  const base = `${item.tool}${item.target ? ` ${item.target}` : ""}`;
  const detail =
    item.state === "error"
      ? item.summary
        ? `failed: ${item.summary}`
        : "failed"
      : item.state === "running" || item.state === "cancelled"
        ? item.state
        : item.summary;
  return detail ? `${base} (${detail})` : base;
}

function renderToolsResult(result: Extract<HistoryResult, { view: "tools" }>): string {
  const range =
    result.windowStart !== undefined && result.windowEnd !== undefined
      ? result.windowStart === result.windowEnd
        ? `, turn ${result.windowStart}`
        : `, turns ${result.windowStart}–${result.windowEnd}`
      : "";
  const header = `Tool calls in ${result.ref}${range}${result.note ? ` (${result.note})` : ""}`;
  const lines =
    result.calls.length === 0
      ? ["No matching tool calls in this window."]
      : result.calls.map((item) => `${item.turn}.${item.index} ${formatToolCallSummary(item)}`);
  const footer: string[] = [];
  if (result.earlier) footer.push(`Earlier: ${call(result.earlier)}`);
  if (result.later) footer.push(`Later: ${call(result.later)}`);
  const first = result.calls[0];
  if (first)
    footer.push(
      `Expand a call: ${call({ ref: result.ref, expand: `${first.turn}.${first.index}` })}`,
    );
  const body = [header, ...lines].join("\n");
  return footer.length > 0 ? `${body}\n\n${footer.join("\n")}` : body;
}

function renderPageAlso(options?: HistoryPageOptions): string {
  const parts: string[] = [];
  if (!options?.user_only) parts.push("user_only: true");
  parts.push('query: "..."');
  if (!options?.include?.includes("tools")) parts.push('include: ["tools"]');
  parts.push("expand: N");
  return `Also: ${parts.join(" · ")}`;
}

export function renderHistoryResult(result: HistoryResult): string {
  if (result.view === "search") return renderSearchResult(result);
  if (result.view === "tools") return renderToolsResult(result);

  const blocks: string[] = [];
  if (result.view === "page") {
    blocks.push(renderPageHeader(result));
  } else {
    const turn = result.turns[0];
    const item = turn?.items[0];
    const base =
      result.view === "item" && turn !== undefined && item?.index !== undefined
        ? `Conversation ${result.ref} · item ${turn.number}.${item.index}`
        : turn !== undefined
          ? `Conversation ${result.ref} · turn ${turn.number} of ${result.totalTurns}`
          : `Conversation ${result.ref}`;
    blocks.push(result.note ? `${base} (${result.note})` : base);
  }

  if (result.systemPrompt !== undefined) blocks.push(`System prompt:\n${result.systemPrompt}`);

  for (const turn of result.turns) {
    blocks.push(renderTurn(result, turn));
  }

  if (result.view === "page" && result.inProgress.length) {
    blocks.push(
      `In progress:\n${result.inProgress.map((turn) => renderTurn(result, turn)).join("\n\n")}`,
    );
  }

  if (result.view === "page") {
    if (result.turns.length === 0 && result.inProgress.length === 0) {
      blocks.push(
        result.totalTurns === 0 ? "No messages yet." : "No matching turns in this range.",
      );
    }
    const footer: string[] = [];
    if (result.earlier) footer.push(`Earlier: ${call(result.earlier)}`);
    if (result.later) footer.push(`Later: ${call(result.later)}`);
    footer.push(renderPageAlso(result.options));
    blocks.push(footer.join("\n"));
  }

  return blocks.join("\n\n");
}

export function renderThreadHistoryOutput(value: JsonValue): string {
  const isResult =
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.view === "string" &&
    (Array.isArray(value.turns) || Array.isArray(value.matches) || Array.isArray(value.calls));
  return isResult ? renderHistoryResult(value as unknown as HistoryResult) : renderRefusal(value);
}
