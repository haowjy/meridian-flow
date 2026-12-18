import { randomUUID } from "node:crypto";
import type { ThreadId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";
import type { Database } from "@meridian/database";
import {
  connectedApps,
  mcpEventSubscriptions,
  threadInboxMessages,
} from "@meridian/database/schema";
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type { SecretCipher } from "../../../../shared/secret-cipher.js";
import type {
  Claim,
  EventSubscription,
  EventSubscriptionStore,
} from "../../ports/event-subscription-store.js";
import { connectedAppGrantActiveSql } from "./connected-app-store.js";

const subs = mcpEventSubscriptions;

// A worker whose lease ran out writes nothing: its successor may hold the subscription.
const held = (claim: Claim) =>
  and(
    eq(subs.id, claim.id),
    eq(subs.claimToken, claim.claimToken),
    gt(subs.claimedUntil, sql`now()`),
  );

const pendingPastWatermark = sql`EXISTS (
  SELECT 1 FROM ${threadInboxMessages}
  WHERE ${threadInboxMessages.threadId} = ${subs.threadId}
    AND ${threadInboxMessages.intent} = 'message'
    AND ${threadInboxMessages.deliveredAt} IS NULL
    AND ${threadInboxMessages.seq} > ${subs.notifiedSeq}
)`;

export function createDrizzleEventSubscriptionStore({
  db,
  cipher,
}: {
  db: Database;
  cipher: SecretCipher;
}): EventSubscriptionStore {
  const conn = () => currentDrizzleDb(db);
  // Expired subscriptions and ones whose grant was disconnected never ring.
  const live = and(
    gt(subs.refreshBefore, sql`now()`),
    connectedAppGrantActiveSql(sql`${subs.grantSid}`),
  );

  return {
    async hasVerifiedCallback(connectedAppId: ConnectedAppId, callbackUrl: string) {
      const [row] = await conn()
        .select({ id: subs.id })
        .from(subs)
        .innerJoin(connectedApps, eq(connectedApps.id, subs.connectedAppId))
        .where(
          and(live, eq(subs.connectedAppId, connectedAppId), eq(subs.callbackUrl, callbackUrl)),
        )
        .limit(1);
      return row !== undefined;
    },

    async upsert(input) {
      const secretCiphertext = cipher.seal(input.secret, input.id);
      const [row] = await conn()
        .insert(subs)
        .values({
          id: input.id,
          connectedAppId: input.connectedAppId,
          grantSid: input.grantSid,
          threadId: input.threadId,
          name: input.name,
          arguments: input.arguments,
          callbackUrl: input.callbackUrl,
          secretCiphertext,
          refreshBefore: input.refreshBefore,
          notifiedSeq: input.initialNotifiedSeq,
          nextAttemptAt: sql`now()`,
        })
        .onConflictDoUpdate({
          target: subs.id,
          set: {
            grantSid: input.grantSid,
            secretCiphertext,
            refreshBefore: input.refreshBefore,
            nextAttemptAt: sql`COALESCE(${subs.nextAttemptAt}, now())`,
          },
        })
        .returning({ notifiedSeq: subs.notifiedSeq });
      if (!row) throw new Error(`Event subscription upsert lost its row: ${input.id}`);
      return row;
    },

    async remove(id) {
      await conn().delete(subs).where(eq(subs.id, id));
    },

    async markDue(threadId: ThreadId) {
      await conn()
        .update(subs)
        .set({ nextAttemptAt: sql`now()` })
        .where(and(eq(subs.threadId, threadId), isNull(subs.nextAttemptAt)));
    },

    async markBehindDue() {
      await conn()
        .update(subs)
        .set({ nextAttemptAt: sql`now()` })
        .where(and(isNull(subs.nextAttemptAt), pendingPastWatermark));
    },

    async claimDue(limit, leaseMs) {
      const claimToken = randomUUID();
      const due = conn()
        .select({ id: subs.id })
        .from(subs)
        .innerJoin(connectedApps, eq(connectedApps.id, subs.connectedAppId))
        .where(
          and(
            live,
            lte(subs.nextAttemptAt, sql`now()`),
            or(isNull(subs.claimedUntil), lte(subs.claimedUntil, sql`now()`)),
          ),
        )
        .orderBy(subs.nextAttemptAt)
        .limit(limit)
        .for("update", { of: subs, skipLocked: true });
      const claimed = await conn()
        .update(subs)
        .set({ claimToken, claimedUntil: sql`now() + make_interval(secs => ${leaseMs / 1000})` })
        .where(inArray(subs.id, due))
        .returning({ id: subs.id });
      if (claimed.length === 0) return [];
      const rows = await conn()
        .select({ subscription: subs, userId: connectedApps.userId })
        .from(subs)
        .innerJoin(connectedApps, eq(connectedApps.id, subs.connectedAppId))
        .where(
          inArray(
            subs.id,
            claimed.map(({ id }) => id),
          ),
        );
      return rows.map(
        ({ subscription: row, userId }): EventSubscription => ({
          id: row.id,
          connectedAppId: row.connectedAppId,
          grantSid: row.grantSid,
          userId,
          threadId: row.threadId,
          name: row.name,
          arguments: row.arguments as Record<string, unknown>,
          callbackUrl: row.callbackUrl,
          secret: cipher.open(row.secretCiphertext, row.id),
          notifiedSeq: row.notifiedSeq,
          failedAttempts: row.failedAttempts,
          claimToken,
        }),
      );
    },

    async advance(claim, seq) {
      await conn()
        .update(subs)
        .set({ notifiedSeq: sql`GREATEST(${subs.notifiedSeq}, ${seq})`, failedAttempts: 0 })
        .where(held(claim));
    },

    async release(claim, retry) {
      await conn()
        .update(subs)
        .set(
          retry
            ? {
                claimToken: null,
                claimedUntil: null,
                failedAttempts: retry.failedAttempts,
                nextAttemptAt: sql`now() + make_interval(secs => ${retry.delayMs / 1000})`,
              }
            : {
                claimToken: null,
                claimedUntil: null,
                nextAttemptAt: sql`CASE WHEN ${pendingPastWatermark} THEN now() ELSE NULL END`,
              },
        )
        .where(held(claim));
    },

    async purgeExpired() {
      const rows = await conn()
        .delete(subs)
        .where(sql`${subs.refreshBefore} <= now()`)
        .returning({ id: subs.id });
      return rows.length;
    },
  };
}
