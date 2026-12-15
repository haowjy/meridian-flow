import type { Failure } from "@meridian/contracts/failures";
import type { AiProviderId } from "@meridian/contracts/providers";
import type { Occurrence } from "../commands";

export type ChatCardCopy =
  | "updates-disconnected"
  | "reply-failed"
  | "reply-declined"
  | "byo-auth-failed"
  | "byo-limit-reached"
  | "byo-credits-exhausted"
  | "byo-unavailable"
  | "compaction-failed"
  | "brief-failed"
  | "retry-refused"
  | "retry-lost"
  | "brief-retry-lost"
  | "brief-stop-failed"
  | "stop-failed"
  | "hand-back-failed"
  | "send-now-failed"
  | "branch-switch-failed"
  | "usage-blocked"
  | "send-failed"
  | "send-unavailable"
  | "compact-enqueue-failed"
  | "switch-draft-failed"
  | "switch-direct-failed"
  | "compact-withdraw-failed"
  | "switch-withdraw-failed";

export type ChatCardAction =
  | "reload"
  | "retry"
  | "edit_message"
  | "retry_brief"
  | "try_again"
  | "add_usage"
  | "byo_recovery"
  | "dismiss"
  | "edit_or_send"
  | "copy"
  | null;

export type ChatCardAnchor =
  | { turn: string }
  | { queuedControl: string }
  | { message: string }
  | "composer";

export type ChatCard = {
  key: string;
  failure: Failure;
  copy: ChatCardCopy;
  action: ChatCardAction;
  anchor: ChatCardAnchor;
  count: number;
  text: string | null;
  requestId: string | null;
  /** The writer's own key a `byo_recovery` card is about; null on every other card. */
  byoProvider: AiProviderId | null;
};

export type ChatCards = {
  cards: ChatCard[];
  anchoredTurnIds: ReadonlySet<string>;
};

export type RetryRefusal = "another-reply" | "other";

export type RetryOutcome =
  | { kind: "refused"; turnId: string; requestId: string; attempt: number; cause: RetryRefusal }
  | { kind: "lost"; turnId: string; requestId: string; attempt: number };

export type BriefStopFailure = { turnId: string } & Occurrence;
