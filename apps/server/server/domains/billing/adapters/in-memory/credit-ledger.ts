import {
  assertPositiveMillicredits,
  type ChargeRefunds,
  type CreditDebitInput,
  type CreditGrantInput,
  type CreditLedger,
  type CreditLotView,
  type CreditTransactionRow,
  capExpiry,
  REFUND_STATUSES,
  refundAdjustment,
  type StripeRefund,
} from "../../domain/credit-ledger.js";
import { displayReasonFor, grantIdentity, lotSourceForGrant } from "../../domain/grant-identity.js";

type LotSource = CreditLotView["source"];

type Lot = {
  id: string;
  userId: string;
  source: LotSource;
  originalMillicredits: bigint;
  balanceMillicredits: bigint;
  expiresAt: Date | null;
  stripeSessionId: string | null;
  stripeSubscriptionId: string | null;
  chargeAmountMinor: number | null;
  refundRevokedMillicredits: bigint;
  reason: string | null;
  createdAt: Date;
};

type Tx = {
  id: string;
  userId: string;
  transactionType: string;
  amountMillicredits: bigint;
  sourceType: string | null;
  reason: string | null;
  usageEventId: string | null;
  createdAt: Date;
  metadata: Record<string, unknown>;
};

type Clock = { now(): Date };

type InMemoryCreditLedgerOptions = {
  clock?: Clock;
  initialTransactions?: Tx[];
};

function unexpired(lot: Lot, now: Date): boolean {
  return lot.expiresAt === null || lot.expiresAt > now || lot.source === "debt";
}

function row(tx: Tx): CreditTransactionRow {
  return {
    id: tx.id,
    transactionType: tx.transactionType,
    amountMillicredits: tx.amountMillicredits.toString(),
    sourceType: tx.sourceType,
    displayReason: displayReasonFor({
      displayReason: typeof tx.metadata.reason === "string" ? tx.metadata.reason : null,
      sourceType: tx.sourceType,
      grantReason: tx.reason,
    }),
    usageEventId: tx.usageEventId,
    createdAt: tx.createdAt.toISOString(),
    metadata: tx.metadata,
  };
}

export function createInMemoryCreditLedger(
  options: InMemoryCreditLedgerOptions = {},
): CreditLedger {
  const clock = options.clock ?? { now: () => new Date() };
  const lots: Lot[] = [];
  const transactions = [...(options.initialTransactions ?? [])];
  const debitIds = new Map<string, string>();

  const endedSubscriptions = new Map<string, Date>();
  const refundsByLot = new Map<string, Map<string, StripeRefund>>();

  function grantLot(input: CreditGrantInput) {
    const amount = assertPositiveMillicredits(input.amountMillicredits);
    const identity = grantIdentity(input);
    const source = identity.sourceType;
    const existing = lots.find((lot) => {
      if (lot.userId !== input.userId || lot.source !== source) return false;
      if (source === "purchase" && identity.stripeSessionId !== null) {
        return lot.stripeSessionId === identity.stripeSessionId;
      }
      return identity.grantReason !== null && lot.reason === identity.grantReason;
    });
    if (existing) {
      const existingTx = transactions.find(
        (tx) =>
          tx.metadata.lotId === existing.id &&
          tx.transactionType === (source === "purchase" ? "purchase" : "grant"),
      );
      if (!existingTx) throw new Error("Credit grant transaction disappeared");
      return { lot: existing, transactionId: existingTx.id, created: false };
    }

    const lotId = crypto.randomUUID();
    const transactionId = crypto.randomUUID();
    const createdAt = clock.now();
    const lot: Lot = {
      id: lotId,
      userId: input.userId,
      source,
      originalMillicredits: amount,
      balanceMillicredits: amount,
      expiresAt: capExpiry(
        input.expiresAt ? new Date(input.expiresAt) : null,
        input.stripeSubscriptionId ? endedSubscriptions.get(input.stripeSubscriptionId) : undefined,
      ),
      stripeSessionId: identity.stripeSessionId,
      stripeSubscriptionId: input.stripeSubscriptionId ?? null,
      chargeAmountMinor: null,
      refundRevokedMillicredits: 0n,
      reason: identity.grantReason,
      createdAt,
    };
    lots.push(lot);
    transactions.push({
      id: transactionId,
      userId: input.userId,
      transactionType: source === "purchase" ? "purchase" : "grant",
      amountMillicredits: amount,
      sourceType: source,
      reason: identity.grantReason,
      usageEventId: null,
      createdAt,
      metadata: {
        ...(input.metadata ?? {}),
        lotId,
        source: input.source,
        sourceType: source,
        reason: input.displayReason ?? null,
        stripeSessionId: input.stripeSessionId ?? null,
        stripeIdempotencyId: input.stripeIdempotencyId ?? null,
      },
    });
    return { lot, transactionId, created: true };
  }

  function applyRefunds(lot: Lot, input: ChargeRefunds): void {
    const refunds = refundsByLot.get(lot.id) ?? new Map<string, StripeRefund>();
    refundsByLot.set(lot.id, refunds);
    lot.chargeAmountMinor ??= input.chargedMinor;
    for (const refund of input.refunds) {
      const previous = refunds.get(refund.id);
      if (
        !previous ||
        REFUND_STATUSES.indexOf(previous.status) < REFUND_STATUSES.indexOf(refund.status)
      ) {
        refunds.set(refund.id, refund);
      }
    }
    const refundedMinor = [...refunds.values()]
      .filter((refund) => refund.status === "succeeded")
      .reduce((total, refund) => total + BigInt(refund.amountMinor), 0n);
    const change = refundAdjustment(
      {
        original: lot.originalMillicredits,
        remaining: lot.balanceMillicredits,
        revokedSoFar: lot.refundRevokedMillicredits,
      },
      refundedMinor,
      BigInt(lot.chargeAmountMinor),
    );
    if (change === 0n) return;
    lot.balanceMillicredits += change;
    lot.refundRevokedMillicredits -= change;
    transactions.push({
      id: crypto.randomUUID(),
      userId: lot.userId,
      transactionType: "refund",
      amountMillicredits: change,
      sourceType: lot.source,
      reason: lot.reason,
      usageEventId: null,
      createdAt: clock.now(),
      metadata: { lotId: lot.id, reason: "Refund" },
    });
  }

  return {
    async grant(input, refunds) {
      const { lot, ...result } = grantLot(input);
      if (refunds?.refunds.length) applyRefunds(lot, refunds);
      return result;
    },

    async debit(input: CreditDebitInput) {
      const amount = assertPositiveMillicredits(input.millicredits);
      const key = `${input.userId}:${input.usageEventId}`;
      const existing = debitIds.get(key);
      if (existing) return { transactionId: existing };

      const consumptionGroupId = crypto.randomUUID();
      const now = clock.now();
      let remaining = amount;
      const spendable = lots
        .filter(
          (lot) =>
            lot.userId === input.userId && unexpired(lot, now) && lot.balanceMillicredits > 0n,
        )
        .sort((a, b) => {
          const aExpiry = a.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
          const bExpiry = b.expiresAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
          return aExpiry - bExpiry || a.createdAt.getTime() - b.createdAt.getTime();
        });

      for (const lot of spendable) {
        if (remaining === 0n) break;
        const consumed = lot.balanceMillicredits < remaining ? lot.balanceMillicredits : remaining;
        lot.balanceMillicredits -= consumed;
        remaining -= consumed;
      }

      if (remaining > 0n) {
        let debt = lots.find((lot) => lot.userId === input.userId && lot.source === "debt");
        if (!debt) {
          debt = {
            id: crypto.randomUUID(),
            userId: input.userId,
            source: "debt",
            originalMillicredits: remaining,
            balanceMillicredits: 0n,
            expiresAt: null,
            stripeSessionId: null,
            stripeSubscriptionId: null,
            chargeAmountMinor: null,
            refundRevokedMillicredits: 0n,
            reason: null,
            createdAt: now,
          };
          lots.push(debt);
        }
        debt.originalMillicredits += remaining;
        debt.balanceMillicredits -= remaining;
      }

      transactions.push({
        id: consumptionGroupId,
        userId: input.userId,
        transactionType: "consumption",
        amountMillicredits: -amount,
        sourceType: null,
        reason: null,
        usageEventId: input.usageEventId,
        createdAt: now,
        metadata: {
          rootThreadId: input.rootThreadId,
          threadId: input.threadId,
          turnId: input.turnId,
          usageEventId: input.usageEventId,
        },
      });
      debitIds.set(key, consumptionGroupId);
      return { transactionId: consumptionGroupId };
    },

    async getBalance(input) {
      const now = clock.now();
      return lots
        .filter((lot) => lot.userId === input.userId && unexpired(lot, now))
        .reduce((sum, lot) => sum + lot.balanceMillicredits, 0n)
        .toString();
    },

    async getBalanceBreakdown(input) {
      const now = clock.now();
      return {
        lots: lots
          .filter((lot) => lot.userId === input.userId && unexpired(lot, now))
          .map((lot) => ({
            source: lot.source,
            balanceMillicredits: lot.balanceMillicredits.toString(),
            originalMillicredits: lot.originalMillicredits.toString(),
            expiresAt: lot.expiresAt?.toISOString() ?? null,
            grantReason: lot.reason,
          })),
      };
    },

    async listTransactions(input) {
      return transactions
        .filter((tx) => tx.userId === input.userId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, input.limit ?? 50)
        .map(row);
    },

    async getThreadDebitTotal(input) {
      return transactions
        .filter(
          (tx) =>
            tx.userId === input.userId &&
            tx.metadata.threadId === input.threadId &&
            tx.amountMillicredits < 0n,
        )
        .reduce((sum, tx) => sum - tx.amountMillicredits, 0n)
        .toString();
    },

    async endSubscription(input) {
      const endedAt = capExpiry(input.endedAt, endedSubscriptions.get(input.subscriptionId));
      if (!endedAt) throw new Error("Missing Stripe subscription end time");
      endedSubscriptions.set(input.subscriptionId, endedAt);
      for (const lot of lots) {
        if (lot.userId === input.userId && lot.stripeSubscriptionId === input.subscriptionId) {
          lot.expiresAt = capExpiry(lot.expiresAt, endedAt);
        }
      }
    },

    async hasUnexpiredLot(input) {
      const source = lotSourceForGrant(input.source);
      const now = clock.now();
      return lots.some((lot) => {
        if (lot.userId !== input.userId || lot.source !== source) return false;
        if (input.source === "free" && !lot.reason?.startsWith("free_tier_")) return false;
        if (source === "subscription") return lot.expiresAt !== null && lot.expiresAt > now;
        return lot.expiresAt === null || lot.expiresAt > now;
      });
    },
  };
}
