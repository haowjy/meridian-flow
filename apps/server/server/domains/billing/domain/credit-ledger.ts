export type CreditGrantSource = "manual" | "stripe" | "subscription" | "free";

export interface CreditGrantInput {
  userId: string;
  source: CreditGrantSource;
  amountMillicredits: string;
  reason?: string | null;
  displayReason?: string | null;
  expiresAt?: string | Date | null;
  stripeSubscriptionId?: string | null;
  stripeGrantId?: string | null;
  metadata?: Record<string, unknown>;
}

export const REFUND_STATUSES = ["pending", "succeeded", "terminal"] as const;
export type RefundStatus = (typeof REFUND_STATUSES)[number];

export interface StripeRefund {
  id: string;
  amountMinor: number;
  status: RefundStatus;
}

export interface StripeGrantReference {
  userId: string;
  stripeGrantId: string;
}

export interface ChargeRefunds {
  chargedMinor: number;
  refunds: readonly StripeRefund[];
}

export interface SubscriptionEnd {
  userId: string;
  subscriptionId: string;
  endedAt: Date;
}

export interface CreditGrantResult {
  transactionId: string;
  created: boolean;
}

export interface CreditDebitInput {
  userId: string;
  rootThreadId: string;
  threadId: string;
  turnId: string;
  millicredits: string;
  usageEventId: string;
}

export interface CreditLotView {
  source: "purchase" | "grant" | "subscription" | "debt";
  balanceMillicredits: string;
  originalMillicredits: string;
  expiresAt: string | null;
  grantReason: string | null;
}

export interface CreditTransactionRow {
  id: string;
  transactionType: string;
  amountMillicredits: string;
  sourceType: string | null;
  displayReason: string | null;
  usageEventId: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}

export interface CreditLedger {
  grant(input: CreditGrantInput): Promise<CreditGrantResult>;
  recordStripeRefunds(input: StripeGrantReference & ChargeRefunds): Promise<void>;
  debit(input: CreditDebitInput): Promise<{ transactionId: string }>;
  getBalance(input: { userId: string }): Promise<string>;
  getBalanceBreakdown(input: { userId: string }): Promise<{ lots: CreditLotView[] }>;
  /** Newest first. `arrivalsOnly` leaves out replies' consumption, so the limit counts only what arrived. */
  listTransactions(input: {
    userId: string;
    limit?: number;
    arrivalsOnly?: boolean;
  }): Promise<CreditTransactionRow[]>;
  getThreadDebitTotal(input: { userId: string; threadId: string }): Promise<string>;
  endSubscription(input: SubscriptionEnd): Promise<void>;
  hasUnexpiredLot(input: { userId: string; source: CreditGrantSource }): Promise<boolean>;
}

export function assertPositiveMillicredits(value: string): bigint {
  const parsed = BigInt(value);
  if (parsed <= 0n) throw new Error(`Millicredits must be positive; got ${value}`);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Millicredits must be at most ${Number.MAX_SAFE_INTEGER}; got ${value}`);
  }
  return parsed;
}

// The lot's change in remaining credit that brings it to the refunded share of its original grant: negative revokes what is unspent, positive restores what a failed refund had taken back
export function refundAdjustment(
  lot: {
    original: bigint;
    remaining: bigint;
    revokedSoFar: bigint;
  },
  refundedMinor: bigint,
  chargedMinor: bigint,
): bigint {
  const refunded = refundedMinor < chargedMinor ? refundedMinor : chargedMinor;
  const delta = (lot.original * refunded) / chargedMinor - lot.revokedSoFar;
  if (delta > 0n) return -(delta < lot.remaining ? delta : lot.remaining);
  return -delta;
}

export function capExpiry(expiry: Date | null, endedAt: Date | undefined): Date | null {
  return endedAt && (!expiry || expiry > endedAt) ? endedAt : expiry;
}
