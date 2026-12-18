import type { ThreadId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";

/** A live MCP Events webhook subscription, with its signing secret opened. */
export interface EventSubscription {
  id: string;
  connectedAppId: ConnectedAppId;
  threadId: ThreadId;
  name: string;
  arguments: Record<string, unknown>;
  callbackUrl: string;
  secret: string;
  refreshBefore: Date;
  /** Inbox `seq` through which this subscription has been rung (or given up on). */
  notifiedSeq: number;
  failedAttempts: number;
}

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

export type RingOutcome =
  | { kind: "delivered"; seq: number }
  | { kind: "abandoned"; seq: number }
  | { kind: "failed"; seq: number; maxAttempts: number };

export interface EventSubscriptionStore {
  /** Whether this principal already proved it controls the callback URL. */
  hasVerifiedCallback(connectedAppId: ConnectedAppId, callbackUrl: string): Promise<boolean>;
  upsert(input: UpsertEventSubscription): Promise<{ notifiedSeq: number }>;
  remove(id: string): Promise<void>;
  /** Unexpired subscriptions on this chat whose grant still holds. */
  liveForThread(threadId: ThreadId): Promise<EventSubscription[]>;
  /** Live subscriptions with a pending inbox message past their watermark. */
  behind(limit: number): Promise<EventSubscription[]>;
  /** Advances the watermark on delivery or abandonment; counts a failure otherwise. */
  recordRing(id: string, outcome: RingOutcome): Promise<void>;
  purgeExpired(): Promise<number>;
}
