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

export interface CreditRevokeInput {
  userId: string;
  source: "stripe" | "subscription";
  stripeIdempotencyId: string;
  millicredits: string;
  stripeRefundId: string;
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
  revoke(input: CreditRevokeInput): Promise<{ revokedMillicredits: string }>;
  expireSubscription(input: { userId: string; subscriptionId: string }): Promise<void>;
  hasUnexpiredLot(input: { userId: string; source: CreditGrantSource }): Promise<boolean>;
}

export function assertPositiveMillicredits(value: string): bigint {
  const parsed = BigInt(value);
  if (parsed <= 0n) throw new Error(`Millicredits must be positive; got ${value}`);
  return parsed;
}
