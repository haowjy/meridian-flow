import type { ModelUsageOwner } from "../../../shared/usage-owner.js";
export type CreditGrantSource = "manual" | "stripe" | "subscription" | "free";

export interface CreditGrantInput {
  userId: string;
  source: CreditGrantSource;
  amountMillicredits: string;
  reason?: string | null;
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

export type CreditDebitInput = ModelUsageOwner & {
  millicredits: string;
  usageEventId: string;
};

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
  grantReason: string | null;
  /** The Stripe object the lot was granted for: a Checkout session id for a purchase. */
  stripeGrantId: string | null;
  usageEventId: string | null;
  createdAt: string;
  metadata: Record<string, unknown>;
}

export interface CreditLedger {
  grant(input: CreditGrantInput): Promise<CreditGrantResult>;
  recordStripeRefunds(input: StripeGrantReference & ChargeRefunds): Promise<void>;
  debit(input: CreditDebitInput): Promise<{ transactionId: string }>;
  getBalance(input: { userId: string }): Promise<string>;
  /** Unexpired lots and the debt lot, in the order a debit spends them. */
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

// What each lot can still spend once debt is drawn across them in spend order, and the debt no lot covers. The balances sum to the ledger's balance when nothing is uncovered.
export function spendableAfterDebt(lots: readonly CreditLotView[]): {
  lots: CreditLotView[];
  uncoveredDebt: bigint;
} {
  let debt = 0n;
  for (const lot of lots) {
    const balance = BigInt(lot.balanceMillicredits);
    if (lot.source === "debt" && balance < 0n) debt -= balance;
  }
  const spendable: CreditLotView[] = [];
  for (const lot of lots) {
    if (lot.source === "debt") continue;
    const balance = BigInt(lot.balanceMillicredits);
    const drawn = debt < balance ? debt : balance;
    debt -= drawn;
    spendable.push({ ...lot, balanceMillicredits: (balance - drawn).toString() });
  }
  return { lots: spendable, uncoveredDebt: debt };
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

export function isUnexpiredLot(lot: CreditLotView, now = new Date()): boolean {
  return lot.expiresAt === null || new Date(lot.expiresAt).getTime() > now.getTime();
}

export function hasPaidCredits(lots: readonly CreditLotView[], now = new Date()): boolean {
  const { lots: spendable } = spendableAfterDebt(lots);
  return spendable.some(
    (lot) =>
      isUnexpiredLot(lot, now) &&
      (lot.source === "subscription" ||
        (lot.source === "purchase" && BigInt(lot.balanceMillicredits) > 0n)),
  );
}

export function capExpiry(expiry: Date | null, endedAt: Date | undefined): Date | null {
  return endedAt && (!expiry || expiry > endedAt) ? endedAt : expiry;
}
