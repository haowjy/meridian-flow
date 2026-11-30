import type { Database } from "@meridian/database";
import { creditLots, creditTransactions } from "@meridian/database/schema";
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
  return currentDrizzleDb(db as never);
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
  if (identity.sourceType === "purchase" && identity.stripeSessionId) {
    return {
      target: creditLots.stripeSessionId,
      where: sql`${creditLots.stripeSessionId} IS NOT NULL`,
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

async function findExistingGrantTransaction(
  tx: ActiveDb,
  input: { userId: string } & GrantIdentity,
): Promise<string | null> {
  const predicates = [
    eq(creditTransactions.userId, input.userId),
    eq(creditLots.sourceType, input.sourceType),
  ];
  if (input.sourceType === "purchase" && input.stripeSessionId) {
    predicates.push(eq(creditLots.stripeSessionId, input.stripeSessionId));
  } else if (input.grantReason) {
    predicates.push(eq(creditLots.grantReason, input.grantReason));
  } else {
    return null;
  }

  const [existing] = await tx
    .select({ id: creditTransactions.id })
    .from(creditTransactions)
    .leftJoin(creditLots, eq(creditTransactions.lotId, creditLots.id))
    .where(and(...predicates))
    .limit(1);
  return existing?.id ?? null;
}

async function findIdempotentLot(
  tx: ActiveDb,
  input: { userId: string } & GrantIdentity,
): Promise<{ id: string } | null> {
  const predicates = [
    eq(creditLots.userId, input.userId),
    eq(creditLots.sourceType, input.sourceType),
  ];
  if (input.sourceType === "purchase" && input.stripeSessionId) {
    predicates.push(eq(creditLots.stripeSessionId, input.stripeSessionId));
  } else if (input.grantReason) {
    predicates.push(eq(creditLots.grantReason, input.grantReason));
  } else {
    return null;
  }

  const [existing] = await tx
    .select({ id: creditLots.id })
    .from(creditLots)
    .where(and(...predicates))
    .limit(1);
  return existing ?? null;
}

export function createDrizzleCreditLedger(db: Database): CreditLedger {
  return {
    async grant(input: CreditGrantInput) {
      return runInDrizzleTransaction(db as never, async () => {
        const amount = assertPositiveMillicredits(input.amountMillicredits);
        const tx = activeDb(db);
        const identity = grantIdentity(input);
        const existingTransactionId = await findExistingGrantTransaction(tx, {
          userId: input.userId,
          ...identity,
        });
        if (existingTransactionId) return { transactionId: existingTransactionId, created: false };

        const values = {
          userId: input.userId,
          sourceType: identity.sourceType,
          originalAmountMillicredits: Number(amount),
          remainingMillicredits: Number(amount),
          expiresAt: input.expiresAt ? new Date(input.expiresAt) : null,
          stripeSessionId: identity.stripeSessionId,
          grantReason: identity.grantReason,
          metadata: {
            ...(input.metadata ?? {}),
            stripeIdempotencyId: input.stripeIdempotencyId ?? null,
          },
        };
        const guard = resolveLotConflictGuard(identity);
        const builder = tx.insert(creditLots).values(values);
        const [lot] = await (guard ? builder.onConflictDoNothing(guard) : builder).returning({
          id: creditLots.id,
        });
        const lotId = lot?.id;
        if (!lotId) {
          const racedTransactionId = await findExistingGrantTransaction(tx, {
            userId: input.userId,
            ...identity,
          });
          if (racedTransactionId) return { transactionId: racedTransactionId, created: false };
          const existingLot = await findIdempotentLot(tx, { userId: input.userId, ...identity });
          if (existingLot) {
            const [existingTransaction] = await tx
              .select({ id: creditTransactions.id })
              .from(creditTransactions)
              .where(
                and(
                  eq(creditTransactions.userId, input.userId),
                  eq(creditTransactions.lotId, existingLot.id),
                ),
              )
              .limit(1);
            if (existingTransaction) {
              return { transactionId: existingTransaction.id, created: false };
            }
          }
        }
        if (!lotId) throw new Error("Failed to create credit lot");
        const [transaction] = await tx
          .insert(creditTransactions)
          .values({
            userId: input.userId,
            transactionType: identity.sourceType === "purchase" ? "purchase" : "grant",
            amountMillicredits: Number(amount),
            lotId,
            metadata: {
              ...(input.metadata ?? {}),
              source: input.source,
              sourceType: identity.sourceType,
              reason: input.displayReason ?? null,
              stripeSessionId: input.stripeSessionId ?? null,
              stripeIdempotencyId: input.stripeIdempotencyId ?? null,
            },
          })
          .returning({ id: creditTransactions.id });
        if (!transaction) throw new Error("Failed to create credit grant transaction");
        return { transactionId: transaction.id, created: true };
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

    async revoke(input) {
      const requested = assertPositiveMillicredits(input.millicredits);
      return runInDrizzleTransaction(db as never, async () => {
        const tx = activeDb(db);
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext('credit_fifo'), hashtext(${input.userId}::text))`,
        );
        const [replay] = await tx
          .select({ amount: creditTransactions.amountMillicredits })
          .from(creditTransactions)
          .where(
            and(
              eq(creditTransactions.userId, input.userId),
              eq(creditTransactions.transactionType, "refund"),
              sql`${creditTransactions.metadata}->>'stripeRefundId' = ${input.stripeRefundId}`,
            ),
          )
          .limit(1);
        if (replay) return { revokedMillicredits: (-toBigInt(replay.amount)).toString() };

        const identity = grantIdentity({ ...input, amountMillicredits: input.millicredits });
        const [lot] = await tx
          .select({ id: creditLots.id, remaining: creditLots.remainingMillicredits })
          .from(creditLots)
          .where(
            and(
              eq(creditLots.userId, input.userId),
              eq(creditLots.sourceType, identity.sourceType),
              identity.stripeSessionId
                ? eq(creditLots.stripeSessionId, identity.stripeSessionId)
                : eq(creditLots.grantReason, identity.grantReason ?? ""),
            ),
          )
          .for("update")
          .limit(1);
        if (!lot) throw new Error(`No credit lot for Stripe id ${input.stripeIdempotencyId}`);

        const remaining = toBigInt(lot.remaining);
        const revoked = requested < remaining ? requested : remaining;
        if (revoked <= 0n) return { revokedMillicredits: "0" };
        await tx
          .update(creditLots)
          .set({ remainingMillicredits: Number(remaining - revoked) })
          .where(eq(creditLots.id, lot.id));
        await tx.insert(creditTransactions).values({
          userId: input.userId,
          transactionType: "refund",
          amountMillicredits: -Number(revoked),
          lotId: lot.id,
          metadata: { reason: "Refund", stripeRefundId: input.stripeRefundId },
        });
        return { revokedMillicredits: revoked.toString() };
      });
    },

    async expireSubscription(input) {
      await activeDb(db)
        .update(creditLots)
        .set({ expiresAt: sql`NOW()` })
        .where(
          and(
            eq(creditLots.userId, input.userId),
            eq(creditLots.sourceType, "subscription"),
            sql`${creditLots.metadata}->>'subscriptionId' = ${input.subscriptionId}`,
            sql`${creditLots.expiresAt} > NOW()`,
          ),
        );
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
