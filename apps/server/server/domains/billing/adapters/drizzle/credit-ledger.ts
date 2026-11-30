import type { Database } from "@meridian/database";
import {
  creditLots,
  creditRefunds,
  creditTransactions,
  endedStripeSubscriptions,
} from "@meridian/database/schema";
import { and, desc, eq, like, type SQL, sql } from "drizzle-orm";
import type { IndexColumn } from "drizzle-orm/pg-core";
import {
  currentDrizzleDb,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import {
  assertPositiveMillicredits,
  type CreditDebitInput,
  type CreditGrantInput,
  type CreditLedger,
  type CreditLotView,
  capExpiry,
  refundAdjustment,
  type StripeGrantReference,
} from "../../domain/credit-ledger.js";
import {
  displayReasonFor,
  type GrantIdentity,
  grantIdentity,
  isFreeTierGrantReason,
  lotSourceForGrant,
} from "../../domain/grant-identity.js";

type ActiveDb = ReturnType<typeof currentDrizzleDb>;
type LotSource = CreditLotView["source"];

function activeDb(db: Database): ActiveDb {
  return currentDrizzleDb(db);
}

function toBigInt(value: unknown): bigint {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value);
  throw new TypeError(`Invalid persisted credit amount: ${String(value)}`);
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function nullableIso(value: unknown): string | null {
  if (value == null) return null;
  return iso(value);
}

interface LotConflictGuard {
  target: IndexColumn | IndexColumn[];
  where: SQL;
}

function resolveLotConflictGuard(identity: GrantIdentity): LotConflictGuard | null {
  if (identity.stripeGrantId) {
    return {
      target: creditLots.stripeGrantId,
      where: sql`${creditLots.stripeGrantId} IS NOT NULL`,
    };
  }
  if (identity.sourceType === "subscription" && identity.grantReason) {
    return {
      target: [creditLots.userId, creditLots.grantReason],
      where: sql`${creditLots.sourceType} = 'subscription' AND ${creditLots.grantReason} IS NOT NULL`,
    };
  }
  if (identity.sourceType === "grant" && isFreeTierGrantReason(identity.grantReason)) {
    return {
      target: [creditLots.userId, creditLots.grantReason],
      where:
        and(eq(creditLots.sourceType, "grant"), like(creditLots.grantReason, "free_tier_%")) ??
        sql`${creditLots.sourceType} = 'grant' AND ${creditLots.grantReason} LIKE 'free_tier_%'`,
    };
  }
  return null;
}

async function lockCreditAccount(tx: ActiveDb, userId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('credit_fifo'), hashtext(${userId}::text))`,
  );
}

async function findExistingGrant(tx: ActiveDb, userId: string, identity: GrantIdentity) {
  const key = identity.stripeGrantId
    ? eq(creditLots.stripeGrantId, identity.stripeGrantId)
    : identity.grantReason
      ? eq(creditLots.grantReason, identity.grantReason)
      : null;
  if (!key) return undefined;
  const [existing] = await tx
    .select({ transactionId: creditTransactions.id })
    .from(creditLots)
    .innerJoin(creditTransactions, eq(creditTransactions.lotId, creditLots.id))
    .where(
      and(
        eq(creditLots.userId, userId),
        eq(creditTransactions.userId, userId),
        eq(creditLots.sourceType, identity.sourceType),
        key,
        eq(
          creditTransactions.transactionType,
          identity.sourceType === "purchase" ? "purchase" : "grant",
        ),
      ),
    )
    .limit(1);
  return existing;
}

async function grantLot(tx: ActiveDb, input: CreditGrantInput) {
  const amount = assertPositiveMillicredits(input.amountMillicredits);
  const identity = grantIdentity(input);
  const existing = await findExistingGrant(tx, input.userId, identity);
  if (existing) return { ...existing, created: false };

  const [end] = input.stripeSubscriptionId
    ? await tx
        .select({ endedAt: endedStripeSubscriptions.endedAt })
        .from(endedStripeSubscriptions)
        .where(eq(endedStripeSubscriptions.stripeSubscriptionId, input.stripeSubscriptionId))
    : [];
  const expiresAt = capExpiry(input.expiresAt ? new Date(input.expiresAt) : null, end?.endedAt);
  const metadata = input.metadata ?? {};
  const guard = resolveLotConflictGuard(identity);
  const insert = tx.insert(creditLots).values({
    userId: input.userId,
    sourceType: identity.sourceType,
    originalAmountMillicredits: Number(amount),
    remainingMillicredits: Number(amount),
    expiresAt,
    stripeGrantId: identity.stripeGrantId,
    stripeSubscriptionId: input.stripeSubscriptionId,
    grantReason: identity.grantReason,
    metadata,
  });
  const [lot] = await (guard ? insert.onConflictDoNothing(guard) : insert).returning({
    id: creditLots.id,
  });
  if (!lot) {
    const raced = await findExistingGrant(tx, input.userId, identity);
    if (!raced) throw new Error("Failed to create credit lot");
    return { ...raced, created: false };
  }

  const [transaction] = await tx
    .insert(creditTransactions)
    .values({
      userId: input.userId,
      transactionType: identity.sourceType === "purchase" ? "purchase" : "grant",
      amountMillicredits: Number(amount),
      lotId: lot.id,
      metadata: {
        ...metadata,
        source: input.source,
        sourceType: identity.sourceType,
        reason: input.displayReason ?? null,
        stripeGrantId: input.stripeGrantId ?? null,
      },
    })
    .returning({ id: creditTransactions.id });
  if (!transaction) throw new Error("Failed to create credit grant transaction");
  return { transactionId: transaction.id, created: true };
}

function stripeLotKey(input: StripeGrantReference) {
  return and(
    eq(creditLots.userId, input.userId),
    eq(creditLots.stripeGrantId, input.stripeGrantId),
  );
}

async function reconcileRefunds(tx: ActiveDb, input: StripeGrantReference): Promise<void> {
  const [lot] = await tx
    .select({
      id: creditLots.id,
      original: creditLots.originalAmountMillicredits,
      remaining: creditLots.remainingMillicredits,
      charged: sql`MAX(${creditRefunds.chargedMinor})`,
      refunded: sql`COALESCE(SUM(${creditRefunds.amountMinor}) FILTER (WHERE ${creditRefunds.status} = 'succeeded'), 0)`,
      revokedSoFar: creditLots.refundRevokedMillicredits,
    })
    .from(creditLots)
    .innerJoin(
      creditRefunds,
      and(
        eq(creditRefunds.userId, creditLots.userId),
        eq(creditRefunds.stripeGrantId, creditLots.stripeGrantId),
      ),
    )
    .where(stripeLotKey(input))
    .groupBy(creditLots.id);

  if (!lot) return;
  const change = refundAdjustment(
    {
      original: BigInt(lot.original),
      remaining: BigInt(lot.remaining),
      revokedSoFar: BigInt(lot.revokedSoFar),
    },
    toBigInt(lot.refunded),
    toBigInt(lot.charged),
  );
  if (change !== 0n) await adjustRefund(tx, input.userId, lot.id, Number(change));
}

async function adjustRefund(
  tx: ActiveDb,
  userId: string,
  lotId: typeof creditLots.$inferSelect.id,
  change: number,
): Promise<void> {
  await tx
    .update(creditLots)
    .set({
      remainingMillicredits: sql`${creditLots.remainingMillicredits} + ${change}`,
      refundRevokedMillicredits: sql`${creditLots.refundRevokedMillicredits} - ${change}`,
    })
    .where(eq(creditLots.id, lotId));
  await tx.insert(creditTransactions).values({
    userId,
    transactionType: "refund",
    amountMillicredits: change,
    lotId,
    metadata: { reason: "Refund" },
  });
}

export function createDrizzleCreditLedger(db: Database): CreditLedger {
  return {
    async grant(input) {
      return runInDrizzleTransaction(db, async () => {
        const tx = activeDb(db);
        if (input.source === "stripe" || input.source === "subscription")
          await lockCreditAccount(tx, input.userId);
        const result = await grantLot(tx, input);
        if (result.created && input.stripeGrantId) {
          await reconcileRefunds(tx, { userId: input.userId, stripeGrantId: input.stripeGrantId });
        }
        return result;
      });
    },

    async hasStripeGrant(input) {
      const [lot] = await activeDb(db)
        .select({ id: creditLots.id })
        .from(creditLots)
        .where(stripeLotKey(input));
      return Boolean(lot);
    },

    async recordStripeRefunds(input) {
      if (!input.refunds.length) return;
      await runInDrizzleTransaction(db, async () => {
        const tx = activeDb(db);
        await lockCreditAccount(tx, input.userId);
        const advanced = await tx
          .insert(creditRefunds)
          .values(
            input.refunds.map((refund) => ({
              stripeRefundId: refund.id,
              userId: input.userId,
              stripeGrantId: input.stripeGrantId,
              chargedMinor: input.chargedMinor,
              amountMinor: refund.amountMinor,
              status: refund.status,
            })),
          )
          .onConflictDoUpdate({
            target: creditRefunds.stripeRefundId,
            set: { status: sql`excluded.status` },
            setWhere: sql`${creditRefunds.status} < excluded.status`,
          })
          .returning({ id: creditRefunds.stripeRefundId });
        if (advanced.length) await reconcileRefunds(tx, input);
      });
    },

    async debit(input: CreditDebitInput) {
      const amount = assertPositiveMillicredits(input.millicredits);
      const tx = activeDb(db);
      const consumptionGroupId = crypto.randomUUID();
      const metadata = JSON.stringify({
        rootThreadId: input.rootThreadId,
        threadId: input.threadId,
        turnId: input.turnId,
      });
      const rows = await tx.execute<{
        remaining_balance: bigint;
        went_negative: boolean;
        consumption_group_id: string;
      }>(sql`
        SELECT *
        FROM consume_credit_lots_fifo(
          ${input.userId}::uuid,
          ${amount},
          ${consumptionGroupId}::uuid,
          ${input.usageEventId},
          ${metadata}::jsonb
        )
      `);
      const row = rows[0];
      if (!row) throw new Error("Failed to create or find credit debit transaction");
      return { transactionId: row.consumption_group_id };
    },

    async getBalance(input) {
      const [row] = await activeDb(db)
        .select({ total: sql<bigint>`COALESCE(SUM(${creditLots.remainingMillicredits}), 0)` })
        .from(creditLots)
        .where(
          and(
            eq(creditLots.userId, input.userId),
            sql`(${creditLots.expiresAt} IS NULL OR ${creditLots.expiresAt} > NOW() OR ${creditLots.sourceType} = 'debt')`,
          ),
        );
      return toBigInt(row?.total).toString();
    },

    async getBalanceBreakdown(input) {
      const rows = await activeDb(db)
        .select({
          source: creditLots.sourceType,
          balanceMillicredits: creditLots.remainingMillicredits,
          originalMillicredits: creditLots.originalAmountMillicredits,
          expiresAt: creditLots.expiresAt,
          grantReason: creditLots.grantReason,
        })
        .from(creditLots)
        .where(
          and(
            eq(creditLots.userId, input.userId),
            sql`(${creditLots.expiresAt} IS NULL OR ${creditLots.expiresAt} > NOW() OR ${creditLots.sourceType} = 'debt')`,
          ),
        )
        .orderBy(creditLots.expiresAt, creditLots.createdAt);
      return {
        lots: rows.map((row) => ({
          source: row.source as LotSource,
          balanceMillicredits: toBigInt(row.balanceMillicredits).toString(),
          originalMillicredits: toBigInt(row.originalMillicredits).toString(),
          expiresAt: nullableIso(row.expiresAt),
          grantReason: row.grantReason ?? null,
        })),
      };
    },

    async listTransactions(input) {
      const rows = await activeDb(db)
        .select({
          id: creditTransactions.id,
          transactionType: creditTransactions.transactionType,
          amountMillicredits: creditTransactions.amountMillicredits,
          sourceType: creditLots.sourceType,
          lotReason: creditLots.grantReason,
          usageEventId: creditTransactions.usageEventId,
          createdAt: creditTransactions.createdAt,
          metadata: creditTransactions.metadata,
        })
        .from(creditTransactions)
        .leftJoin(creditLots, eq(creditTransactions.lotId, creditLots.id))
        .where(eq(creditTransactions.userId, input.userId))
        .orderBy(desc(creditTransactions.createdAt))
        .limit(input.limit ?? 50);
      return rows.map((row) => ({
        id: row.id,
        transactionType: row.transactionType,
        amountMillicredits: toBigInt(row.amountMillicredits).toString(),
        sourceType: row.sourceType ?? null,
        displayReason: displayReasonFor({
          displayReason:
            row.metadata &&
            typeof row.metadata === "object" &&
            typeof (row.metadata as Record<string, unknown>).reason === "string"
              ? ((row.metadata as Record<string, unknown>).reason as string)
              : null,
          sourceType: row.sourceType ?? null,
          grantReason: row.lotReason ?? null,
        }),
        usageEventId: row.usageEventId ?? null,
        createdAt: iso(row.createdAt),
        metadata: (row.metadata && typeof row.metadata === "object" ? row.metadata : {}) as Record<
          string,
          unknown
        >,
      }));
    },

    async getThreadDebitTotal(input) {
      const [row] = await activeDb(db)
        .select({ total: sql<bigint>`COALESCE(SUM(-${creditTransactions.amountMillicredits}), 0)` })
        .from(creditTransactions)
        .where(
          and(
            eq(creditTransactions.userId, input.userId),
            sql`${creditTransactions.amountMillicredits} < 0`,
            sql`${creditTransactions.metadata}->>'threadId' = ${input.threadId}`,
          ),
        );
      return toBigInt(row?.total).toString();
    },

    async endSubscription(input) {
      await runInDrizzleTransaction(db, async () => {
        const tx = activeDb(db);
        await lockCreditAccount(tx, input.userId);
        const [end] = await tx
          .insert(endedStripeSubscriptions)
          .values({
            stripeSubscriptionId: input.subscriptionId,
            userId: input.userId,
            endedAt: input.endedAt,
          })
          .onConflictDoUpdate({
            target: endedStripeSubscriptions.stripeSubscriptionId,
            set: { endedAt: sql`LEAST(${endedStripeSubscriptions.endedAt}, excluded.ended_at)` },
          })
          .returning({ endedAt: endedStripeSubscriptions.endedAt });
        if (!end) throw new Error("Failed to record Stripe subscription deletion");
        await tx
          .update(creditLots)
          .set({ expiresAt: end.endedAt })
          .where(
            and(
              eq(creditLots.userId, input.userId),
              eq(creditLots.stripeSubscriptionId, input.subscriptionId),
              sql`(${creditLots.expiresAt} IS NULL OR ${creditLots.expiresAt} > ${end.endedAt.toISOString()}::timestamptz)`,
            ),
          );
      });
    },

    async hasUnexpiredLot(input) {
      const sourceType = lotSourceForGrant(input.source);
      const expiryPredicate =
        sourceType === "subscription"
          ? sql`${creditLots.expiresAt} > NOW()`
          : sql`(${creditLots.expiresAt} IS NULL OR ${creditLots.expiresAt} > NOW())`;
      const freeTierPredicate =
        input.source === "free"
          ? and(eq(creditLots.sourceType, "grant"), like(creditLots.grantReason, "free_tier_%"))
          : undefined;
      const [row] = await activeDb(db)
        .select({ id: creditLots.id })
        .from(creditLots)
        .where(
          and(
            eq(creditLots.userId, input.userId),
            eq(creditLots.sourceType, sourceType),
            expiryPredicate,
            freeTierPredicate,
          ),
        )
        .limit(1);
      return Boolean(row);
    },
  };
}
