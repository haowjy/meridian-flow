import type { Thread, Turn } from "@meridian/contracts/protocol";
import type { ThreadActivityNode } from "@meridian/contracts/threads";
import { turnSubagentFacts } from "@meridian/thread-client";
import { subagentCurrentToolLabel, subagentMarkName } from "./display";

function distinctSubagentName(agentName: string, title?: string | null): string | null {
  const trimmed = title?.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLocaleLowerCase();
  const agent = agentName.trim().toLocaleLowerCase();
  const mark = subagentMarkName(agentName).trim().toLocaleLowerCase();
  if (lower === agent || lower === mark || lower === `${agent} subagent`) return null;
  if (agent === "subagent" && lower === "subagent") return null;
  return trimmed;
}

export type SubagentRunStatus = "running" | "done" | "failed" | "cancelled" | "unknown";
export type SubagentRun = {
  threadId: string | null;
  ref: string | null;
  execution: string | null;
  agentName: string;
  name: string | null;
  status: SubagentRunStatus;
  startedAt: string | null;
  endedAt: string | null;
  liveTool: string | null;
  originTurnId: string | null;
  parentThreadId: string | null;
  deliveryMode: "direct" | "background_notification" | null;
};

export type SubagentRunKey = { threadId: string } | { ref: string } | { execution: string };

export function statusFromSources(input: {
  savedRunning?: boolean;
  outcome?: unknown;
  live?: boolean;
  endedAt?: string | null;
}): SubagentRunStatus {
  if (input.outcome === "succeeded") return "done";
  if (input.outcome === "failed" || input.outcome === "cancelled") return input.outcome;
  if (input.live) return "running";
  if (input.endedAt) return input.savedRunning ? "unknown" : "unknown";
  return input.savedRunning ? "unknown" : "unknown";
}

export function runFromActivity(node: ThreadActivityNode): SubagentRun {
  const live = node.status.kind === "awake";
  const status = statusFromSources({
    live,
    outcome: node.spawnStatus === "running" ? undefined : node.spawnStatus,
    endedAt: node.runEndedAt,
  });
  const agentName = node.agentName?.trim() || "Subagent";
  return {
    threadId: node.threadId,
    ref: node.ref,
    execution: null,
    agentName,
    name: distinctSubagentName(agentName, node.title),
    status,
    startedAt: node.runStartedAt ?? null,
    endedAt: node.runEndedAt ?? null,
    liveTool: node.currentTool
      ? subagentCurrentToolLabel(
          node.currentTool.toolName,
          node.currentTool.input,
          node.status.kind === "awake" && node.status.phase === "waiting",
        )
      : null,
    originTurnId: node.originTurnId ?? null,
    parentThreadId: node.parentThreadId ?? null,
    deliveryMode: node.deliveryMode ?? null,
  };
}

export function runFromThread(
  thread: Thread,
  savedStatus: Thread["spawnStatus"],
  startedAt?: string | null,
  endedAt?: string | null,
): SubagentRun {
  const agentName = thread.agentName?.trim() || "Subagent";
  return {
    threadId: thread.id,
    ref: null,
    execution: null,
    agentName,
    name: distinctSubagentName(agentName, thread.title),
    status: statusFromSources({
      savedRunning: savedStatus === "running",
      outcome: savedStatus === "running" ? undefined : savedStatus,
      live: savedStatus === "running" && !endedAt,
      endedAt,
    }),
    startedAt: startedAt ?? null,
    endedAt: endedAt ?? null,
    liveTool: null,
    originTurnId: null,
    parentThreadId: thread.parentThreadId ?? null,
    deliveryMode: null,
  };
}

export function indexSubagentRuns(runs: Iterable<SubagentRun>) {
  const byThreadId = new Map<string, SubagentRun>();
  const byRef = new Map<string, SubagentRun>();
  const byExecution = new Map<string, SubagentRun>();
  for (const run of runs) {
    if (run.threadId) byThreadId.set(run.threadId, run);
    if (run.ref) byRef.set(run.ref, run);
    if (run.execution) byExecution.set(run.execution, run);
  }
  return { byThreadId, byRef, byExecution };
}

export function buildSubagentRuns(
  nodes: readonly ThreadActivityNode[],
  turns: readonly Turn[],
): SubagentRun[] {
  const byThread = new Map(nodes.map((node) => [node.threadId, runFromActivity(node)]));
  const runs = new Map<string, SubagentRun>();
  for (const turn of turns) {
    const facts = turnSubagentFacts(turn);
    for (const { card } of facts.invocations) {
      const live = byThread.get(card.childThreadId ?? "");
      const running = card.terminalAt === null;
      const status = statusFromSources({
        savedRunning: running,
        outcome: card.outcome,
        live: live?.status === "running",
        endedAt: live?.endedAt ?? card.terminalAt,
      });
      const agentName = card.agentName || live?.agentName || "Subagent";
      const run: SubagentRun = {
        threadId: card.childThreadId ?? null,
        ref: live?.ref ?? null,
        execution: card.execution ?? null,
        agentName,
        name: distinctSubagentName(agentName, card.title) ?? live?.name ?? null,
        status,
        startedAt: card.startedAt,
        endedAt: card.terminalAt ?? live?.endedAt ?? null,
        liveTool: live?.liveTool ?? null,
        originTurnId: turn.id,
        parentThreadId: turn.threadId,
        deliveryMode: card.deliveryMode,
      };
      runs.set(`execution:${card.execution ?? card.toolCallId}`, run);
      if (run.threadId) runs.set(`thread:${run.threadId}`, run);
      if (run.ref) runs.set(`ref:${run.ref}`, run);
    }
    const completion = facts.completion;
    if (completion) {
      const update = completion.update;
      const live = byThread.get(update.childThreadId);
      const card = runs.get(`thread:${update.childThreadId}`);
      const run: SubagentRun = {
        threadId: update.childThreadId,
        ref: update.handle,
        execution: update.execution,
        agentName: update.agentName || live?.agentName || card?.agentName || "Subagent",
        name: live?.name ?? card?.name ?? null,
        status: statusFromSources({ outcome: update.outcome }),
        startedAt: live?.startedAt ?? card?.startedAt ?? null,
        endedAt: completion.completedAt ?? live?.endedAt ?? null,
        liveTool: null,
        originTurnId: live?.originTurnId ?? card?.originTurnId ?? null,
        parentThreadId: completion.threadId,
        deliveryMode: live?.deliveryMode ?? card?.deliveryMode ?? null,
      };
      runs.set(`thread:${run.threadId}`, run);
      runs.set(`ref:${run.ref}`, run);
      if (run.execution) runs.set(`execution:${run.execution}`, run);
    }
  }
  for (const [threadId, live] of byThread)
    if (!runs.has(`thread:${threadId}`)) runs.set(`thread:${threadId}`, live);
  return [...new Set(runs.values())];
}
