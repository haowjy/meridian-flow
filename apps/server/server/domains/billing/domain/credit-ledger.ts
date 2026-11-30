export type CreditGrantSource = "manual" | "stripe" | "subscription" | "free";

export interface CreditGrantInput {
  userId: string;
  source: CreditGrantSource;
  amountMillicredits: string;
  reason?: string | null;
  displayReason?: string | null;
  expiresAt?: string | Date | null;
  stripeSessionId?: string | null;
  stripeIdempotencyId?: string | null;
  metadata?: Record<string, unknown>;
}

// What a charge has refunded so far, as a share of what it charged; the ledger turns it into a share of the lot's original grant
export interface CreditRefundInput {
  userId: string;
  source: "stripe" | "subscription";
  stripeIdempotencyId: string;
  refundedMinor: number;
  chargedMinor: number;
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
  debit(input: CreditDebitInput): Promise<{ transactionId: string }>;
  getBalance(input: { userId: string }): Promise<string>;
  getBalanceBreakdown(input: { userId: string }): Promise<{ lots: CreditLotView[] }>;
  listTransactions(input: { userId: string; limit?: number }): Promise<CreditTransactionRow[]>;
  getThreadDebitTotal(input: { userId: string; threadId: string }): Promise<string>;
  // Idempotent: moves the lot to exactly the refunded share, revoking or restoring the difference, never below zero
  reconcileRefund(input: CreditRefundInput): Promise<void>;
  expireSubscription(input: { userId: string; subscriptionId: string }): Promise<void>;
  hasUnexpiredLot(input: { userId: string; source: CreditGrantSource }): Promise<boolean>;
}

export function assertPositiveMillicredits(value: string): bigint {
  const parsed = BigInt(value);
  if (parsed <= 0n) throw new Error(`Millicredits must be positive; got ${value}`);
  return parsed;
}

// The lot's change in remaining credit that brings it to the refunded share of its original grant: negative revokes what is unspent, positive restores what a failed refund had taken back
export function refundAdjustment(
  lot: {
    original: bigint;
    remaining: bigint;
    revokedSoFar: bigint;
  },
  input: CreditRefundInput,
): bigint {
  const refunded = BigInt(Math.min(input.refundedMinor, input.chargedMinor));
  const delta = (lot.original * refunded) / BigInt(input.chargedMinor) - lot.revokedSoFar;
  if (delta > 0n) return -(delta < lot.remaining ? delta : lot.remaining);
  return -delta < lot.revokedSoFar ? -delta : lot.revokedSoFar;
}
