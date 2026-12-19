import type { ThreadId, UserId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";

/** An MCP Events webhook subscription, with its signing secret opened. */
export interface EventSubscription {
  id: string;
  connectedAppId: ConnectedAppId;
  grantSid: string | null;
  /** The user the connected app acts for. */
  userId: UserId;
  threadId: ThreadId;
  name: string;
  arguments: Record<string, unknown>;
  callbackUrl: string;
  secret: string;
}

/** One claimed attempt to ring one inbox message; the only permission to send it. */
export interface ClaimedAttempt {
  subscription: EventSubscription;
  /** The inbox message this attempt rings. */
  seq: number;
  /** Which attempt on that message this is, from 1. */
  attempt: number;
  /** Fresh for this claim; every later write names it. */
  claimToken: string;
}

export type Claim = { subscriptionId: string; claimToken: string; seq: number };

export interface UpsertEventSubscription {
  id: string;
  connectedAppId: ConnectedAppId;
  grantSid: string | null;
  threadId: ThreadId;
  name: string;
  arguments: Record<string, unknown>;
  callbackUrl: string;
  secret: string;
  refreshBefore: Date;
  /** Watermark for a new subscription; a refresh keeps the stored one. */
  initialNotifiedSeq: number;
}

/**
 * Each subscription has one retry clock (`next_attempt_at`), and an attempt is claimed against it
 * before anything is sent. Rings, subscribes and the sweep only make a row due; they never move
 * the retry of a message still waiting.
 */
export interface EventSubscriptionStore {
  /** Whether this principal already proved it controls the callback URL. */
  hasVerifiedCallback(connectedAppId: ConnectedAppId, callbackUrl: string): Promise<boolean>;
  /**
   * Creates the subscription due now, or refreshes it keeping its watermark and attempt count. A
   * refresh ends any claim in progress, since it may carry a new grant or secret.
   */
  upsert(input: UpsertEventSubscription): Promise<{ notifiedSeq: number }>;
  /** The client's own unsubscribe. */
  remove(id: string): Promise<void>;
  /** Makes this chat's subscriptions due now unless they wait to retry a message still waiting. */
  markDue(threadId: ThreadId): Promise<void>;
  /** The same, for every subscription with a message waiting past its watermark. */
  markBehindDue(): Promise<void>;
  /** Live subscriptions due now, oldest first. */
  dueIds(limit: number): Promise<string[]>;
  /**
   * Claims the next attempt on a due subscription, choosing its head message under the row's lock:
   * `windowsMs[n - 1]` is how long attempt n holds the subscription (its retry delay), and a head
   * that already had `windowsMs.length` attempts is given up on without sending. Null when the
   * subscription isn't due or nothing waits (it is left idle). The secret is opened after the
   * claim commits, so a secret that can't be opened spends the attempt like a failed POST.
   */
  claim(id: string, windowsMs: readonly number[]): Promise<ClaimedAttempt | null>;
  /** Whether the claim still holds the subscription and its window hasn't passed. */
  stillHeld(claim: Claim): Promise<boolean>;
  /**
   * Moves the watermark past the claimed message (rung or given up on) and resets its count; the
   * row is due again at once if more waits. False when the claim no longer holds.
   */
  settle(claim: Claim): Promise<boolean>;
  /** Deletes the subscription if the claim still holds it (access was lost). */
  removeClaimed(claim: Claim): Promise<void>;
  purgeExpired(): Promise<number>;
}
