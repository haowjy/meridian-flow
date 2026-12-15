import {
  classifyCommandFailure,
  classifyReplyFailure,
  classifyUnavailable,
  type Failure,
  type FailureOccurrence,
  usageFailure,
} from "@meridian/contracts/failures";
import type { Turn } from "@meridian/contracts/protocol";
import {
  isProviderDeclined,
  replyByoProvider,
  replyProviderError,
} from "@meridian/contracts/protocol";
import { type ControlBody, isHandoffSeed, readCompactionFacts } from "@meridian/contracts/threads";
import { type CommandFailure, occurrenceKey } from "../commands";
import type { UnresolvedHandBack } from "../hand-back/operation";
import type { FailedSendNow } from "../hand-back/send-now";
import { usageBlockedMessages } from "../run-state/fold-messages";
import type { RunStateView } from "../run-state/run-state-view";
import { latestRow, retryableHandoffSeed } from "../view/latest-row";
import type { NormalizedTurns } from "../view/normalize-turns";
import { classifyTurn } from "../view/transcript-model";
import { handBackCards } from "./hand-back-cards";
import type { BriefStopFailure, ChatCard, ChatCardAnchor, ChatCards, RetryOutcome } from "./types";

export type CardControl = { id: string; control: ControlBody } & (
  | { status: "sending" | "queued"; failure?: never }
  | { status: "failed" | "withdraw_failed"; failure: CommandFailure }
);

export type ChatCardsInput = {
  threadId: string;
  unavailable?: FailureOccurrence | null;
  turns: NormalizedTurns;
  runState: RunStateView;
  handBack: readonly (UnresolvedHandBack | FailedSendNow)[];
  retries: readonly RetryOutcome[];
  briefStops: readonly BriefStopFailure[];
  controls: readonly CardControl[];
  movingTurnIds?: ReadonlySet<string>;
  sends: ReadonlyMap<string, CommandFailure>;
};

function replyFailure(turn: Turn): Failure {
  const metadata =
    turn.metadata && typeof turn.metadata === "object" && !Array.isArray(turn.metadata)
      ? turn.metadata
      : {};
  const provider = metadata.providerError;
  const status =
    provider && typeof provider === "object" && !Array.isArray(provider) ? provider.status : null;
  return classifyReplyFailure({
    reason: typeof metadata.reason === "string" ? metadata.reason : null,
    status: typeof status === "number" ? status : null,
  });
}

function card(
  fields: Pick<ChatCard, "key" | "failure" | "copy" | "action" | "anchor"> &
    Partial<Pick<ChatCard, "count" | "text" | "requestId" | "byoProvider">>,
): ChatCard {
  return { count: 1, text: null, requestId: null, byoProvider: null, ...fields };
}

/**
 * Local writer message batch that a provider-declined assistant turn answered, in transcript order.
 * Empty when the reply is inherited or had no local writer turn (e.g. a system/handoff run).
 */
export function refusedReplyEditableBatch(
  turns: readonly Turn[],
  threadId: string,
  failedTurn: Turn,
): Turn[] {
  if (failedTurn.threadId !== threadId || failedTurn.role !== "assistant") return [];
  if (failedTurn.reservedForUserTurnIds.length === 0) return [];
  const reserved = new Set(failedTurn.reservedForUserTurnIds);
  return turns.filter(
    (candidate) =>
      reserved.has(candidate.id) &&
      candidate.threadId === threadId &&
      candidate.role === "user" &&
      candidate.origin === "writer",
  );
}

export function chatCards(input: ChatCardsInput): ChatCards {
  const normalized = input.turns;
  const { turns } = normalized;
  const latest = latestRow(turns);
  const cards: ChatCard[] = [];
  const anchored = new Set<string>();
  const onTurn = (id: string): ChatCardAnchor => {
    anchored.add(id);
    return { turn: id };
  };

  const blocked = usageBlockedMessages(input.runState);
  const oldest = blocked.reduce<number | null>(
    (seq, item) => (seq === null || item.seq < seq ? item.seq : seq),
    null,
  );
  if (oldest !== null)
    cards.push(
      card({
        key: `usage:${input.threadId}:${oldest}`,
        failure: usageFailure(input.runState.record?.blocked?.reason ?? "credits_exhausted"),
        copy: "usage-blocked",
        action: "add_usage",
        anchor: "composer",
      }),
    );
  if (input.unavailable)
    cards.push(
      card({
        key: input.unavailable.occurrenceId,
        failure: input.unavailable.failure,
        copy: "updates-disconnected",
        action: "reload",
        anchor: "composer",
      }),
    );
  cards.push(...handBackCards(input.handBack, input.runState));

  const eligible = new Set(turns.slice(latest?.index ?? 0));
  const current = (turn: Turn) => eligible.has(turn);
  const placedById = new Map(normalized.placed.map((turn) => [turn.id, turn]));
  const turnsById = new Map(turns.map((turn) => [turn.id, turn]));
  const retryableSeed = retryableHandoffSeed(turns);
  const canRecover = (turn: Turn) => (isHandoffSeed(turn) ? turn === retryableSeed : current(turn));
  const compactQueued = input.controls.some((control) => control.control.kind === "compact");
  for (const turn of turns) {
    if (turn.status !== "error" || !canRecover(turn)) continue;
    if (isHandoffSeed(turn)) {
      cards.push(
        card({
          key: turn.id,
          failure: replyFailure(turn),
          copy: "brief-failed",
          action: "retry_brief",
          anchor: onTurn(turn.id),
          text: turn.error,
        }),
      );
    } else if (turn.role === "compaction") {
      if (readCompactionFacts(turn).trigger !== "manual") continue;
      if (compactQueued) continue;
      cards.push(
        card({
          key: turn.id,
          failure: replyFailure(turn),
          copy: "compaction-failed",
          action: "try_again",
          anchor: onTurn(turn.id),
          text: turn.error,
        }),
      );
    } else if (turn.role === "assistant" && classifyTurn(turn) === "bubble") {
      const failure = replyFailure(turn);
      const byoCopy =
        failure.cause.code === "byo_auth_failed"
          ? ("byo-auth-failed" as const)
          : failure.cause.code === "byo_limit_reached"
            ? ("byo-limit-reached" as const)
            : failure.cause.code === "byo_credits_exhausted"
              ? ("byo-credits-exhausted" as const)
              : failure.cause.code === "byo_unavailable"
                ? ("byo-unavailable" as const)
                : null;
      const byoProvider = byoCopy ? replyByoProvider(turn.metadata) : null;
      const effectiveByoCopy = byoProvider ? byoCopy : null;
      const declined = !effectiveByoCopy && isProviderDeclined(turn.metadata);
      const providerMessage = declined
        ? replyProviderError(turn.metadata)?.message.trim() || null
        : null;
      const canEditMessage =
        declined && refusedReplyEditableBatch(turns, input.threadId, turn).length > 0;
      cards.push(
        card({
          key: turn.id,
          failure,
          copy: effectiveByoCopy ?? (declined ? "reply-declined" : "reply-failed"),
          action: effectiveByoCopy ? "byo_recovery" : canEditMessage ? "edit_message" : "retry",
          anchor: onTurn(turn.id),
          text: providerMessage,
          byoProvider,
        }),
      );
    }
  }

  for (const outcome of input.retries) {
    const target = placedById.get(outcome.turnId);
    if (!target) continue;
    const key = occurrenceKey(outcome);
    if (outcome.kind === "refused") {
      cards.push(
        card({
          key,
          failure: classifyCommandFailure({
            kind: "refused",
            status: outcome.cause === "another-reply" ? 409 : null,
          }),
          copy: "retry-refused",
          action: null,
          anchor: onTurn(target.id),
          requestId: outcome.requestId,
        }),
      );
    } else if (target.status === "error" && canRecover(target)) {
      cards.push(
        card({
          key,
          failure: classifyCommandFailure({ kind: "lost" }),
          copy: isHandoffSeed(target) ? "brief-retry-lost" : "retry-lost",
          action: "try_again",
          anchor: onTurn(target.id),
          requestId: outcome.requestId,
        }),
      );
    }
  }

  for (const stop of input.briefStops) {
    const seed = turnsById.get(stop.turnId);
    if (!seed || (seed.status !== "pending" && seed.status !== "streaming")) continue;
    cards.push(
      card({
        key: occurrenceKey(stop),
        failure: classifyCommandFailure({ kind: "lost" }),
        copy: "brief-stop-failed",
        action: "try_again",
        anchor: onTurn(stop.turnId),
      }),
    );
  }

  for (const [turnId, failure] of input.sends) {
    if (input.movingTurnIds?.has(turnId)) continue;
    const missing = failure.code === "thread_not_found";
    cards.push(
      card({
        key: occurrenceKey(failure),
        failure: missing
          ? classifyUnavailable("thread_not_found", 404)
          : classifyCommandFailure(failure),
        copy: missing ? "send-unavailable" : "send-failed",
        action: missing ? "copy" : "edit_or_send",
        anchor: { message: turnId },
      }),
    );
  }

  for (const control of input.controls) {
    if (control.status === "failed") {
      const failure = control.failure;
      cards.push(
        card({
          key: occurrenceKey(failure),
          failure: classifyCommandFailure({ kind: failure.kind }),
          copy:
            control.control.kind === "compact"
              ? "compact-enqueue-failed"
              : control.control.mode === "draft"
                ? "switch-draft-failed"
                : "switch-direct-failed",
          action: "retry",
          anchor: { queuedControl: control.id },
        }),
      );
    } else if (control.status === "withdraw_failed") {
      const failure = control.failure;
      cards.push(
        card({
          key: occurrenceKey(failure),
          failure: classifyCommandFailure({ kind: failure.kind }),
          copy:
            control.control.kind === "compact"
              ? "compact-withdraw-failed"
              : "switch-withdraw-failed",
          action: "try_again",
          anchor: { queuedControl: control.id },
        }),
      );
    }
  }

  return { cards, anchoredTurnIds: anchored };
}
