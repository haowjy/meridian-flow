import type { JsonValue, ThreadSnapshotResponse } from "@meridian/contracts/protocol";
import {
  type ProviderErrorResponse,
  type QuestionAnswer,
  readCompactionFacts,
  readHandoffBrief,
  readHandoffSeed,
  readWriteModeSwitch,
  replyProviderError,
  type ThreadAsk,
  type Turn,
} from "@meridian/contracts/threads";
import {
  type AskReceipt,
  askReceipt,
  branchControlsFor,
  type ChatAsks,
  type ChatCard,
  type ChatCards,
  chatCards,
  type DeliveryEvent,
  durableControls,
  EMPTY_CHAT_ASKS,
  type FoldDigest,
  normalizeTurns,
  type OpenAsk,
  openAsk,
  type RowIdentity,
  receiveAsks,
  switchState,
  type TranscriptView,
  type TurnStats,
  toolFailed,
  type ViewItem,
  type ViewRow,
  viewTranscript,
  type WorkReceipt,
  type WriterReferenceOccurrence,
  waitingWriterMessages,
  workReceipt,
} from "@meridian/thread-client";
import { oneLine, truncate } from "../../core/output";
import { viewOfLive } from "./run-state";
import { asRecord, liveStatusLabel } from "./transcript";

export const CHAT_VIEW_VERSION = 3;

const TEXT_LIMIT = 1_500;

export type ChatViewInputs = {
  turns: "snapshot";
  inherited: "omitted";
  localRecords: "none";
  cards: "snapshot facts";
  standIns: "none";
  opening: "none";
  liveActivity: "none";
  queued: "snapshot run state";
  backgroundReports: "not fetched";
};

export type ChatTool = {
  name: string;
  status: string;
  isError: boolean;
  failed: boolean;
  callId?: string | null;
  input?: JsonValue | null;
  result?: JsonValue | null;
  message?: string | null;
  streamedOutput?: string | null;
  metadata?: JsonValue | null;
  workReceipt?: WorkReceipt | null;
};

export type ChatDelivery = {
  turnId: string;
  childThreadId: string | null;
  agentName: string | null;
  title: string | null;
  sender: DeliveryEvent["sender"] | null;
  outcome: string | null;
  message: string;
};

export type ChatItem =
  | {
      kind: "process";
      visible: boolean;
      digest: FoldDigest;
      runs: Array<{ run: "reasoning"; text: string } | { run: "activity"; tools: ChatTool[] }>;
    }
  | { kind: "text"; text: string }
  | {
      kind: "report";
      summary: string;
      partial: boolean;
      artifacts: number;
      reason: string | null;
      payload?: JsonValue;
      artifactRefs?: unknown[];
    }
  | {
      kind: "artifact";
      blockType: string;
      card: string | null;
      body: string | null;
      content?: JsonValue;
      direct?: unknown;
    }
  | { kind: "delivery"; groups: { id: string; events: ChatDelivery[] }[] };

export type ChatRow = {
  identity: RowIdentity;
  renderKey: string;
  kind: ViewRow["kind"];
  role: Turn["role"];
  status: Turn["status"];
  inheritedFrom: string | null;
  queued: boolean;
  continuing: boolean;
  branch?: { index: number; total: number; siblingIds: readonly string[] };
  text?: string;
  occurrences?: { references: WriterReferenceOccurrence[]; skills: unknown[] };
  error?: string;
  failureReason?: string;
  providerError?: ProviderErrorResponse;
  model?: string;
  usage?: { inputTokens: number; outputTokens: number; costUsd: string };
  items?: ChatItem[];
  finalFrom?: number;
  hiddenToolCalls?: string[];
  workReceipts?: WorkReceipt[];
  response?: { parts: string[]; stats: TurnStats };
  compaction?: ReturnType<typeof readCompactionFacts>;
  writeMode?: string;
  handoff?: ReturnType<typeof readHandoffSeed> & { latest: boolean; brief: string | null };
  ask?: AskReceipt;
  references?: Array<{ threadId: string; title: string | null }>;
};

export type ChatViewEnvelope = {
  chatView: typeof CHAT_VIEW_VERSION;
  thread: {
    id: string;
    ref: string | null;
    title: string | null;
    projectId: string;
    workId: string | null;
    agentName: string | null;
    turnCount: number;
    totalCostUsd: string;
  };
  live: {
    status: string;
    runningTurnId: string | null;
    pending: number;
    mode: string;
    switchQueued: string | null;
    actionRequired: boolean;
    chatState: ThreadSnapshotResponse["chatState"];
  };
  inputs: ChatViewInputs;
  cards: ChatCard[];
  asks: ThreadAsk[];
  openAsk: OpenAsk["ask"] | null;
  rows: ChatRow[];
  showing: number;
  total: number;
};

export type RowSelection = { full: boolean; turnId?: string; last?: number };

export function chatSnapshot(
  snapshot: Pick<ThreadSnapshotResponse, "asks" | "liveState" | "thread">,
  turns: Turn[],
): { view: TranscriptView; cards: ChatCards } {
  const runState = viewOfLive(snapshot.liveState);
  const controls = durableControls(runState.record?.items ?? []);
  const waiting = waitingWriterMessages(runState, snapshot.asks);
  const normalized = normalizeTurns({ turns });
  const cards = chatCards({
    threadId: snapshot.thread?.id ?? "",
    turns: normalized,
    runState,
    sends: new Map(),
    handBack: [],
    retries: [],
    briefStops: [],
    controls,
  });
  const view = viewTranscript({
    normalized,
    activity: { awaitingSubagents: false },
    queued: new Set(waiting.map((item) => item.id)),
    anchoredTurnIds: cards.anchoredTurnIds,
  });
  return { view, cards };
}

export function selectRows(
  rows: readonly ViewRow[],
  options: RowSelection,
): { rows: ViewRow[]; total: number } {
  const matched = options.turnId
    ? rows.filter((row) => row.turn.id.startsWith(options.turnId ?? ""))
    : [...rows];
  const last = options.full || options.turnId ? matched.length : (options.last ?? 20);
  return { rows: matched.slice(-last), total: matched.length };
}

function switchLine(live: ThreadSnapshotResponse["liveState"]) {
  const queued = switchState(viewOfLive(live))?.rows.find((row) => row.status === "queued");
  return { mode: live.runState.mode, switchQueued: queued?.mode ?? null };
}

export function projectChatView(
  snapshot: ThreadSnapshotResponse,
  { view, cards }: { view: TranscriptView; cards: ChatCards },
  options: RowSelection,
): ChatViewEnvelope {
  const { rows, total } = selectRows(view.rows, options);
  const { thread } = snapshot;
  const asks = receiveAsks(EMPTY_CHAT_ASKS, snapshot.asks);
  return {
    chatView: CHAT_VIEW_VERSION,
    thread: {
      id: thread.id,
      ref: thread.ref,
      title: thread.title,
      projectId: thread.projectId,
      workId: thread.workId,
      agentName: thread.agentName,
      turnCount: thread.turnCount,
      totalCostUsd: thread.totalCostUsd,
    },
    live: {
      status: liveStatusLabel(snapshot),
      runningTurnId: snapshot.liveState.runState.execution?.currentTurnId ?? null,
      pending: snapshot.liveState.runState.items.length,
      ...switchLine(snapshot.liveState),
      actionRequired: snapshot.chatState.state === "needs_you",
      chatState: snapshot.chatState,
    },
    inputs: {
      turns: "snapshot",
      inherited: "omitted",
      localRecords: "none",
      cards: "snapshot facts",
      standIns: "none",
      opening: "none",
      liveActivity: "none",
      queued: "snapshot run state",
      backgroundReports: "not fetched",
    },
    cards: cards.cards,
    asks: snapshot.asks,
    openAsk: openAsk(asks, snapshot.turns)?.ask ?? null,
    rows: rows.map((row) => chatRow(row, view, asks, options)),
    showing: rows.length,
    total,
  };
}

function chatRow(
  row: ViewRow,
  view: TranscriptView,
  asks: ChatAsks,
  limits: { full: boolean },
): ChatRow {
  const { turn } = row;
  const out: ChatRow = {
    identity: row.identity,
    renderKey: row.renderKey,
    kind: row.kind,
    role: turn.role,
    status: turn.status,
    inheritedFrom: row.inherited?.ownerThreadId ?? null,
    queued: row.queued,
    continuing: row.continuing,
  };
  const branch = branchControlsFor(turn);
  if (branch) {
    out.branch = {
      index: branch.index + 1,
      total: branch.total,
      siblingIds: turn.siblingIds,
    };
  }
  if (turn.error) out.error = turn.error;
  if (turn.role === "assistant" && turn.status === "error") {
    const reason = asRecord(turn.metadata).reason;
    if (typeof reason === "string") out.failureReason = reason;
    const provider = replyProviderError(turn.metadata);
    if (provider)
      out.providerError = limits.full
        ? provider
        : { ...provider, message: truncate(oneLine(provider.message), 300) };
  }
  if (turn.model) out.model = turn.model;
  if (turn.role === "assistant")
    out.usage = {
      inputTokens: turn.inputTokens,
      outputTokens: turn.outputTokens,
      costUsd: turn.totalCostUsd,
    };
  const writer = view.writer.get(turn.id);
  if (writer) {
    out.text = limits.full ? writer.text : truncate(writer.text, TEXT_LIMIT);
    out.occurrences = { references: writer.references, skills: writer.skills };
  }
  const assistant = view.items.get(turn.id);
  if (assistant) {
    out.items = assistant.items.map((item) => chatItem(item, limits));
    if (row.deliveries.length)
      out.items.push({
        kind: "delivery",
        groups: row.deliveries.map((group) => ({
          id: group.id,
          events: group.events.map(chatDelivery),
        })),
      });
    out.finalFrom = assistant.finalFrom;
    if (limits.full) out.workReceipts = assistant.workReceipts;
    if (assistant.hiddenToolCallIds.length) out.hiddenToolCalls = assistant.hiddenToolCallIds;
  }
  if (row.kind === "delivery")
    out.items = [
      {
        kind: "delivery",
        groups: row.deliveries.map((group) => ({
          id: group.id,
          events: group.events.map(chatDelivery),
        })),
      },
    ];
  if (row.response)
    out.response = { parts: row.response.parts.map((part) => part.id), stats: row.response.stats };
  if (row.kind === "compaction") out.compaction = readCompactionFacts(turn);
  if (row.kind === "write-mode") {
    const mode = readWriteModeSwitch(turn)?.mode;
    if (mode) out.writeMode = mode;
  }
  if (row.kind === "handoff-seed") {
    const seed = readHandoffSeed(turn);
    if (seed) out.handoff = { ...seed, latest: row.latest, brief: readHandoffBrief(turn) };
  }
  if (row.kind === "thread-reference") out.references = [...row.references];
  if (turn.role === "assistant") {
    const receipt = askReceipt(asks, turn.id);
    if (receipt) out.ask = receipt;
  }
  return out;
}

function chatDelivery(event: DeliveryEvent): ChatDelivery {
  return {
    turnId: event.turn.id,
    childThreadId: event.childThreadId ?? null,
    agentName: event.agentName ?? null,
    title: event.title ?? null,
    sender: event.sender ?? null,
    outcome: event.subagentUpdate?.outcome ?? null,
    message: event.message,
  };
}

function chatItem(item: ViewItem, limits: { full: boolean }): ChatItem {
  const clip = (text: string) => (limits.full ? text : truncate(text, TEXT_LIMIT));
  switch (item.kind) {
    case "process":
      return {
        kind: "process",
        visible: item.visible,
        digest: item.digest,
        runs: item.runs.map((run) =>
          run.kind === "reasoning"
            ? {
                run: "reasoning",
                text: clip(run.texts.join("\n")),
              }
            : {
                run: "activity",
                tools: run.tools.map((tool) => ({
                  name: tool.toolName,
                  status: tool.status,
                  isError: tool.isError,
                  failed: toolFailed(tool),
                  ...(limits.full
                    ? {
                        callId: tool.toolCallId,
                        input: tool.input,
                        result: tool.result,
                        message: tool.message,
                        streamedOutput: tool.streamedOutput,
                        metadata: tool.metadata,
                        workReceipt: workReceipt(tool),
                      }
                    : {}),
                })),
              },
        ),
      };
    case "text":
      return { kind: "text", text: clip(item.text) };
    case "report":
      return {
        kind: "report",
        summary: clip(item.report.summary),
        partial: item.report.partial === true,
        artifacts: item.report.artifacts.length,
        reason: item.report.reason ?? null,
        ...(limits.full
          ? { payload: item.report.payload, artifactRefs: item.report.artifacts }
          : {}),
      };
    case "artifact":
      return {
        kind: "artifact",
        blockType: item.block.blockType,
        card: item.cardKind,
        body: item.text === null ? null : clip(item.text),
        ...(limits.full ? { content: item.block.content, direct: item.direct } : {}),
      };
  }
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function plainDigest(digest: FoldDigest): string {
  const parts: string[] = [];
  if (digest.invokedSkills.length) parts.push(`invoked ${digest.invokedSkills.join(", ")}`);
  if (digest.readDocuments) parts.push(`read ${plural(digest.readDocuments, "doc")}`);
  if (digest.steps && digest.failed) {
    parts.push(plural(digest.steps + digest.failed, "step"));
    parts.push(`${digest.failed} failed`);
  } else if (digest.failed) {
    parts.push(`${plural(digest.failed, "step")} failed`);
  } else if (digest.steps) {
    parts.push(plural(digest.steps, "step"));
  }
  return parts.join(", ");
}

function sumDigests(items: readonly ChatItem[]): FoldDigest {
  const total: FoldDigest = { invokedSkills: [], readDocuments: 0, steps: 0, failed: 0 };
  for (const item of items) {
    if (item.kind !== "process" || !item.visible) continue;
    for (const slug of item.digest.invokedSkills)
      if (!total.invokedSkills.includes(slug)) total.invokedSkills.push(slug);
    total.readDocuments += item.digest.readDocuments;
    total.steps += item.digest.steps;
    total.failed += item.digest.failed;
  }
  return total;
}

function setApartReferences(
  text: string,
  references: readonly WriterReferenceOccurrence[],
): string {
  let out = text;
  for (const { from } of [...references].sort((a, b) => b.from - a.from))
    if (from > 0 && !/\s/.test(text[from - 1] ?? " "))
      out = `${out.slice(0, from)} ${out.slice(from)}`;
  return out;
}

function indent(text: string, by = "  "): string[] {
  return text.split("\n").map((line) => `${by}${line}`);
}

function rowLines(row: ChatRow): string[] {
  const flags = [
    row.inheritedFrom ? `inherited from ${row.inheritedFrom}` : "",
    row.queued ? "queued" : "",
    row.continuing ? "reply continues" : "",
    row.status === "complete" ? "" : row.status,
  ].filter(Boolean);
  const tag = flags.length ? ` (${flags.join(", ")})` : "";
  const version = row.branch ? ` [${row.branch.index}/${row.branch.total}]` : "";
  const id = `[${row.identity.turnId ?? "local"} ${row.identity.kind}#${row.identity.occurrence}]`;
  const lines: string[] = [];
  switch (row.kind) {
    case "compaction": {
      const facts = row.compaction;
      const tokens =
        facts?.tokensBefore != null && facts.tokensAfter != null
          ? `, ${facts.tokensBefore} to ${facts.tokensAfter} tokens`
          : "";
      lines.push(`compaction: ${facts?.trigger ?? "auto"}${tokens}${version}${tag} ${id}`);
      if (facts?.instructions) lines.push(...indent(`instructions: ${facts.instructions}`));
      break;
    }
    case "write-mode":
      lines.push(`write mode: ${row.writeMode ?? "?"}${tag} ${id}`);
      break;
    case "handoff-seed":
      lines.push(
        `handoff brief: from ${row.handoff?.sourceThreadId ?? "?"}${row.handoff?.latest ? " (latest)" : ""}${tag} ${id}`,
      );
      if (row.handoff?.brief) lines.push(...indent(`brief: ${oneLine(row.handoff.brief)}`));
      break;
    case "thread-reference":
      lines.push(
        `references: ${(row.references ?? []).map((ref) => ref.title ?? ref.threadId).join(", ")}${tag} ${id}`,
      );
      break;
    case "turn":
      if (row.items) {
        const summary = plainDigest(sumDigests(row.items));
        lines.push(
          `${row.role === "assistant" ? "reply" : row.role}: ${summary || "no steps folded"}${tag} ${id}`,
        );
      } else {
        const text = oneLine(setApartReferences(row.text ?? "", row.occurrences?.references ?? []));
        lines.push(`you: ${text}${version}${tag} ${id}`);
      }
      break;
  }
  if (row.error) lines.push(...indent(`error: ${row.error}`));
  if (row.failureReason) lines.push(...indent(`failure reason: ${row.failureReason}`));
  if (row.providerError)
    lines.push(
      ...indent(
        `provider error (${row.providerError.status ?? "in-stream"}): ${row.providerError.message}`,
      ),
    );
  const deliveryLines: string[] = [];
  row.items?.forEach((item, index) => {
    const marker = index === row.finalFrom ? "answer: " : "";
    switch (item.kind) {
      case "process": {
        if (!item.visible) break;
        const tools = item.runs.flatMap((run) =>
          run.run === "activity"
            ? run.tools.map((t) => (t.failed ? `${t.name} failed` : t.name))
            : [],
        );
        const reasoning = item.runs.filter((run) => run.run === "reasoning").length;
        lines.push(
          ...indent(
            `fold: ${plainDigest(item.digest) || "reasoning"}${tools.length ? ` (${tools.join(", ")})` : ""}${reasoning ? `${tools.length ? "; " : " ("}${plural(reasoning, "thinking run")}${tools.length ? "" : ")"}` : ""}`,
          ),
        );
        break;
      }
      case "text":
        lines.push(...indent(`${marker}text: ${item.text.trim()}`));
        break;
      case "report":
        lines.push(
          ...indent(
            `${marker}report${item.partial ? " (partial)" : ""}: ${oneLine(item.summary)}${item.artifacts ? ` [${plural(item.artifacts, "artifact")}]` : ""}`,
          ),
        );
        break;
      case "artifact":
        lines.push(
          ...indent(
            `${marker}card: ${item.card ?? item.blockType}${item.card === null && item.body ? `: ${oneLine(item.body)}` : ""}`,
          ),
        );
        break;
      case "delivery":
        for (const group of item.groups)
          deliveryLines.push(
            ...indent(`delivery:${group.id} ${group.events.map(deliveryLine).join("; ")}`),
          );
        break;
    }
  });
  if (row.ask) lines.push(...indent(askLine(row.ask)));
  lines.push(...deliveryLines);
  return lines;
}

function askLine({ ask, resolution }: AskReceipt): string {
  const { questions } = ask.payload;
  const answers =
    resolution.kind === "answers"
      ? resolution.answers.map(answerLine)
      : questions.map(() => resolution.kind);
  return [
    `asked ${ask.id}:`,
    ...questions.map(
      (item, index) => `    ${index + 1}. ${oneLine(item.question)} -> ${answers[index]}`,
    ),
  ].join("\n");
}

function answerLine(answer: QuestionAnswer): string {
  switch (answer.kind) {
    case "option":
      return answer.label;
    case "text":
      return `text: ${oneLine(answer.text)}`;
    case "skipped":
      return "skipped";
  }
}

function openAskLines(ask: OpenAsk["ask"]): string[] {
  const { questions } = ask.payload;
  return [
    `  open question ${ask.id}: ${questions.length} question${questions.length === 1 ? "" : "s"}`,
    ...questions.flatMap(({ question, options }, index) => [
      `    ${index + 1}. ${oneLine(question)}`,
      ...options.map(
        (option) =>
          `      - ${option.label}${option.recommended ? " (recommended)" : ""}${option.description ? `: ${oneLine(option.description)}` : ""}`,
      ),
    ]),
  ];
}

function deliveryLine(event: ChatDelivery): string {
  const sender = event.sender;
  const senderName = sender
    ? sender.title?.trim()
      ? sender.ref
        ? `${sender.title.trim()} (${sender.ref})`
        : sender.title.trim()
      : sender.ref
    : null;
  return `${senderName ? `from ${senderName}:` : (event.agentName ?? "message")}${event.outcome ? ` ${event.outcome}` : ""}${event.childThreadId ? ` [${event.childThreadId}]` : ""}${event.message && !event.outcome ? ` ${oneLine(event.message)}` : ""}`;
}

function cardLine(card: ChatCard): string {
  const anchor =
    typeof card.anchor === "string"
      ? card.anchor
      : "turn" in card.anchor
        ? `turn ${card.anchor.turn}`
        : "message" in card.anchor
          ? `message ${card.anchor.message}`
          : `queued command ${card.anchor.queuedControl}`;
  const words = card.text ? `: ${oneLine(card.text)}` : "";
  return `  card ${card.copy}${words} on ${anchor}${card.action ? ` [${card.action}]` : ""} ${card.key}`;
}

export function renderChatView(view: ChatViewEnvelope): string {
  const { thread, live, inputs } = view;
  const lines = [
    `thread ${thread.id}${thread.ref ? ` (${thread.ref})` : ""}: ${thread.title ?? "(untitled)"}`,
    `  project ${thread.projectId}  work ${thread.workId ?? "(none)"}  agent ${thread.agentName ?? "?"}`,
    `  live ${live.status}${live.runningTurnId ? ` running ${live.runningTurnId}` : ""}  pending ${live.pending}  mode ${live.mode}${live.switchQueued ? ` (switching to ${live.switchQueued})` : ""}${live.actionRequired ? "  ACTION REQUIRED" : ""}  cost $${thread.totalCostUsd}`,
    `  chatView ${view.chatView}  rows: showing ${view.showing} of ${view.total}${view.showing < view.total ? " (--full or --turn for more)" : ""}`,
    `  inputs: turns from ${inputs.turns}; inherited history ${inputs.inherited}; local records ${inputs.localRecords}, cards from ${inputs.cards}, stand-ins ${inputs.standIns}, live activity ${inputs.liveActivity}; queued from ${inputs.queued}; background reports ${inputs.backgroundReports}`,
  ];
  const queued = view.rows.filter((row) => row.queued).length;
  for (const card of view.cards) lines.push(cardLine(card));
  if (view.openAsk) lines.push(...openAskLines(view.openAsk));
  for (const row of view.rows) {
    lines.push("");
    lines.push(...rowLines(row));
  }
  if (queued) lines.push("", `queued: ${queued}`);
  return lines.join("\n");
}
