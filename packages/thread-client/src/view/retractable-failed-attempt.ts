import { isProviderDeclined, type Turn } from "@meridian/contracts/protocol";
import { retryTargetOf } from "@meridian/contracts/threads";
import { replyDrawsNothing } from "./reply-draws-nothing";
import { deliveriesUnder } from "./transcript-model";

export type FailedAttemptMember = {
  turn: Turn;
  delivered: readonly Turn[];
};

export function isFailedAttemptTurn(turn: Turn): boolean {
  return turn.status === "error" && (turn.role === "assistant" || turn.role === "compaction");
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

export function failedAttemptMembers(turns: readonly Turn[], latest: Turn): FailedAttemptMember[] {
  const chain = failedAttemptChain(turns, latest);
  if (chain.length === 0) return [];
  const nextByPrev = new Map<string, Turn>();
  for (const turn of turns)
    if (turn.prevTurnId && !nextByPrev.has(turn.prevTurnId)) nextByPrev.set(turn.prevTurnId, turn);
  return chain.map((turn) => ({
    turn,
    delivered: turn.role === "assistant" ? deliveriesUnder(turn, nextByPrev) : [],
  }));
}

export function canRetractFailedAttempt(
  latest: Turn | null | undefined,
  members: readonly FailedAttemptMember[],
): boolean {
  if (
    latest?.role !== "assistant" ||
    latest.status !== "error" ||
    latest.forgottenBy != null ||
    !isProviderDeclined(latest.metadata)
  )
    return false;
  const pending = members.filter(({ turn }) => turn.forgottenBy == null);
  return (
    pending.length > 0 &&
    pending.every(
      ({ turn, delivered }) =>
        !turn.blocks.some((block) => block.blockType === "tool_use") &&
        (turn.role === "compaction" || replyDrawsNothing(turn, delivered)),
    )
  );
}
