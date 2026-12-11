import { isProviderDeclined } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import { isClosingRow, retryTargetOf, type Turn } from "@meridian/contracts/threads";
import { deliveriesUnder, replyDrawsNothing } from "@meridian/thread-client/view";
import { type BlockRepository, toClientSafeBlock } from "../../threads/index.js";
import { turnGraph } from "../../threads/ports/turn-graph.js";
import { type LatestRowTurns, latestRowAt } from "./latest-row.js";

export interface AppendedTurns {
  closes: boolean;
  reservationExecutionId: string | null;
  retries: string | null;
}

export function appendedTurns(
  turns: ReadonlyArray<Pick<Turn, "role" | "origin" | "metadata" | "executionId">>,
): AppendedTurns {
  const reservation = turns.find(
    (turn) => (turn.role === "assistant" || turn.role === "compaction") && turn.executionId,
  );
  return {
    closes: turns.some(isClosingRow),
    reservationExecutionId: reservation?.executionId ?? null,
    retries:
      turns.map((turn) => retryTargetOf(turn as Turn)).find((target) => target !== null) ?? null,
  };
}

export interface AttemptMember {
  turn: Turn;
  delivered: readonly Turn[];
}

export interface ForgettingFacts {
  latest: Turn | null;
  failedSeeds: readonly Turn[];
  members: readonly AttemptMember[];
}

export interface FailureEnd {
  turnId: string;
  end: "retried" | "forgotten" | "moved_on";
}

export interface ForgettingDecision {
  forget: readonly string[];
  ends: readonly FailureEnd[];
  reason: "retried" | "forgotten" | null;
}

export interface FailedAttemptRetractionFacts {
  hasLease: boolean;
  hasPendingWriter: boolean;
  latest: Turn | null;
  members: readonly AttemptMember[];
  writerIds: readonly string[];
}

export interface FailedAttemptRetractionDecision {
  handBack: string[];
  forgetTurnIds: TurnId[];
  latestTurnId: TurnId | null;
}

const NOTHING: ForgettingDecision = { forget: [], ends: [], reason: null };

export function isFailedAttemptTurn(turn: Turn): boolean {
  return turn.status === "error" && (turn.role === "assistant" || turn.role === "compaction");
}

function isHandoffSeed(turn: Turn): boolean {
  const metadata = turn.metadata;
  return (
    turn.role === "system" &&
    !!metadata &&
    typeof metadata === "object" &&
    !Array.isArray(metadata) &&
    metadata.kind === "derivation_seed" &&
    metadata.derivation === "handoff"
  );
}

function attemptHasToolUse(members: readonly AttemptMember[]): boolean {
  return members.some(({ turn }) => turn.blocks.some((block) => block.blockType === "tool_use"));
}

function attemptDrawsNothing(members: readonly AttemptMember[]): boolean {
  return members.every(
    ({ turn, delivered }) => turn.role === "compaction" || replyDrawsNothing(turn, delivered),
  );
}

export function failedAttemptChain(turns: readonly Turn[], latest: Turn): Turn[] {
  if (!isFailedAttemptTurn(latest)) return [];
  const byId = new Map(turns.map((turn) => [turn.id, turn]));
  const reservationFor = new Map<string, Turn>();
  for (const turn of turns) {
    const metadata = turn.metadata;
    const replyId =
      metadata && typeof metadata === "object" && !Array.isArray(metadata)
        ? metadata.retryReplyId
        : undefined;
    if (typeof replyId === "string" && !reservationFor.has(replyId))
      reservationFor.set(replyId, turn);
  }

  const chain: Turn[] = [];
  const seen = new Set<string>();
  let cursor: Turn | undefined = byId.get(latest.id) ?? latest;
  while (cursor && !seen.has(cursor.id)) {
    seen.add(cursor.id);
    if (isFailedAttemptTurn(cursor)) chain.push(cursor);
    const target = retryTargetOf(cursor);
    const next: Turn | undefined = target
      ? byId.get(target)
      : cursor.role === "assistant"
        ? reservationFor.get(cursor.id)
        : undefined;
    cursor = next && next.id !== cursor.id ? next : undefined;
  }
  return chain;
}

export function canRetractFailedAttempt(
  latest: Turn | null | undefined,
  members: readonly AttemptMember[],
): boolean {
  if (
    latest?.role !== "assistant" ||
    latest.status !== "error" ||
    latest.forgottenBy != null ||
    !isProviderDeclined(latest.metadata)
  )
    return false;
  const pending = members.filter(({ turn }) => turn.forgottenBy == null);
  return pending.length > 0 && !attemptHasToolUse(pending) && attemptDrawsNothing(pending);
}

export function decideFailedAttemptRetraction(
  facts: FailedAttemptRetractionFacts,
  targetTurnId: string,
): FailedAttemptRetractionDecision {
  if (
    facts.hasLease ||
    facts.hasPendingWriter ||
    facts.latest?.id !== targetTurnId ||
    !canRetractFailedAttempt(facts.latest, facts.members) ||
    facts.writerIds.length === 0
  ) {
    return { handBack: [], forgetTurnIds: [], latestTurnId: null };
  }
  const forgetTurnIds = facts.members
    .filter(({ turn }) => turn.forgottenBy == null)
    .map(({ turn }) => turn.id);
  return {
    handBack: [...facts.writerIds],
    forgetTurnIds,
    latestTurnId: facts.latest.id,
  };
}

export function decideForgetting(
  facts: ForgettingFacts,
  appended: AppendedTurns,
): ForgettingDecision {
  if (!appended.closes) return NOTHING;
  const seedEnds: FailureEnd[] = facts.failedSeeds.map((seed) => ({
    turnId: seed.id,
    end: "moved_on",
  }));
  const attempt = facts.members.map((member) => member.turn);
  const { latest } = facts;
  if (!latest || !isFailedAttemptTurn(latest) || attempt.length === 0)
    return { forget: [], ends: seedEnds, reason: null };
  const pending = facts.members.filter((member) => member.turn.forgottenBy == null);
  const latestEnds = (end: FailureEnd["end"]): FailureEnd[] =>
    latest.forgottenBy == null ? [{ turnId: latest.id, end }] : [];
  const kept = (): ForgettingDecision => ({
    forget: [],
    ends: [...seedEnds, ...latestEnds("moved_on")],
    reason: null,
  });
  if (latest.executionId && appended.reservationExecutionId === latest.executionId) return kept();
  if (attemptHasToolUse(pending)) return kept();
  if (appended.retries === latest.id)
    return {
      forget: pending.map((member) => member.turn.id),
      ends: [...seedEnds, ...latestEnds("retried")],
      reason: "retried",
    };
  if (!attemptDrawsNothing(pending)) return kept();
  const forget = pending.map((member) => member.turn.id);
  return forget.length === 0
    ? { forget, ends: [...seedEnds, ...latestEnds("moved_on")], reason: null }
    : { forget, ends: [...seedEnds, ...latestEnds("forgotten")], reason: "forgotten" };
}

export interface ForgettingDeps {
  turns: LatestRowTurns;
  blocks: Pick<BlockRepository, "listByTurnIds">;
}

export async function loadAttemptMembers(
  deps: ForgettingDeps,
  threadId: ThreadId,
  latest: Turn,
): Promise<AttemptMember[]> {
  if (!isFailedAttemptTurn(latest)) return [];
  const rawGraph = await turnGraph(deps.turns).listByThread(threadId);
  const graph = rawGraph.map((turn) => (turn.id === latest.id ? latest : turn));
  const nextByPrev = new Map<string, Turn>();
  for (const turn of graph)
    if (turn.prevTurnId && !nextByPrev.has(turn.prevTurnId)) nextByPrev.set(turn.prevTurnId, turn);
  const chain = failedAttemptChain(graph, latest);

  const visitedBy = new Map<string, Turn[]>();
  for (const turn of chain) {
    if (turn.role !== "assistant") continue;
    const visited: Turn[] = [];
    deliveriesUnder(turn, nextByPrev, (next) => visited.push(next));
    visitedBy.set(turn.id, visited);
  }
  const wanted = new Map<string, Turn>();
  for (const turn of chain) if (turn.forgottenBy == null) wanted.set(turn.id, turn);
  for (const visited of visitedBy.values()) for (const turn of visited) wanted.set(turn.id, turn);
  const blocksByTurn = new Map<string, ReturnType<typeof toClientSafeBlock>[]>();
  for (const block of await deps.blocks.listByTurnIds([...wanted.keys()] as TurnId[])) {
    const list = blocksByTurn.get(block.turnId) ?? [];
    list.push(toClientSafeBlock(block));
    blocksByTurn.set(block.turnId, list);
  }
  const withBlocks = (turn: Turn): Turn => ({ ...turn, blocks: blocksByTurn.get(turn.id) ?? [] });
  const hydrated = new Map(nextByPrev);
  for (const turn of wanted.values())
    if (turn.prevTurnId && hydrated.get(turn.prevTurnId)?.id === turn.id)
      hydrated.set(turn.prevTurnId, withBlocks(turn));

  return chain.map((turn) => ({
    turn: turn.forgottenBy == null ? withBlocks(turn) : { ...turn, blocks: [] },
    delivered: turn.role === "assistant" ? deliveriesUnder(turn, hydrated) : [],
  }));
}

export async function loadForgettingFacts(
  deps: ForgettingDeps,
  threadId: ThreadId,
  leaf: TurnId | null,
): Promise<ForgettingFacts> {
  const { latest, walkedOver } = await latestRowAt(deps.turns, leaf);
  const newestSeed = walkedOver.find(isHandoffSeed);
  const failedSeeds = newestSeed?.status === "error" ? [newestSeed] : [];
  if (!latest || !isFailedAttemptTurn(latest)) {
    return { latest, failedSeeds, members: [] };
  }
  return {
    latest,
    failedSeeds,
    members: await loadAttemptMembers(deps, threadId, latest),
  };
}
