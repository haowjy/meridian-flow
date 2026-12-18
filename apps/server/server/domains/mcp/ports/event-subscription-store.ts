import type { ThreadId, UserId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";

/** An MCP Events webhook subscription claimed for delivery, with its signing secret opened. */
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
  /** Inbox `seq` through which this subscription has been rung (or given up on). */
  notifiedSeq: number;
  /** Failed POSTs of the item just past `notifiedSeq`. */
  failedAttempts: number;
  /** This claim's lease token; writes under the claim count only while the lease holds. */
  claimToken: string;
}

export type Claim = Pick<EventSubscription, "id" | "claimToken">;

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
 * Each subscription has one delivery schedule (`next_attempt_at`, `failed_attempts`) and at most
 * one claimant across processes. Rings, subscribes and the sweep only mark work due; only a claim
 * attempts delivery, so a burst of rings spends one attempt per schedule step.
 */
export interface EventSubscriptionStore {
  /** Whether this principal already proved it controls the callback URL. */
  hasVerifiedCallback(connectedAppId: ConnectedAppId, callbackUrl: string): Promise<boolean>;
  /** Creates the subscription due now, or refreshes it keeping its watermark and schedule. */
  upsert(input: UpsertEventSubscription): Promise<{ notifiedSeq: number }>;
  remove(id: string): Promise<void>;
  /** Marks this chat's idle subscriptions due now; a scheduled retry keeps its time. */
  markDue(threadId: ThreadId): Promise<void>;
  /** Marks idle subscriptions with a pending inbox message past their watermark due now. */
  markBehindDue(): Promise<void>;
  /** Claims up to `limit` due, live, unclaimed subscriptions for `leaseMs` of database time. */
  claimDue(limit: number, leaseMs: number): Promise<EventSubscription[]>;
  /** Moves the watermark past an item delivered or given up on, and resets its failures. */
  advance(claim: Claim, seq: number): Promise<void>;
  /**
   * Ends a claim. With `retry`, the next attempt waits until then; without, the subscription is
   * due now if something still waits past its watermark, else idle.
   */
  release(claim: Claim, retry: { failedAttempts: number; delayMs: number } | null): Promise<void>;
  purgeExpired(): Promise<number>;
}
