import { randomUUID } from "node:crypto";
import type { ThreadId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";
import type { Database } from "@meridian/database";
import {
  connectedApps,
  mcpEventSubscriptions,
  threadInboxMessages,
} from "@meridian/database/schema";
import { and, asc, eq, gt, isNull, lte, or, type SQL, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  runInRootDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import type { SecretCipher } from "../../../../shared/secret-cipher.js";
import type {
  Claim,
  ClaimedAttempt,
  EventSubscriptionStore,
} from "../../ports/event-subscription-store.js";
import { connectedAppGrantActiveSql } from "./connected-app-store.js";

const subs = mcpEventSubscriptions;
const inbox = threadInboxMessages;

const waiting = (seq: SQL) => sql`EXISTS (
  SELECT 1 FROM ${inbox}
  WHERE ${inbox.threadId} = ${subs.threadId}
    AND ${inbox.intent} = 'message'
    AND ${inbox.deliveredAt} IS NULL
    AND ${seq}
)`;

const pendingPastWatermark = waiting(sql`${inbox.seq} > ${subs.notifiedSeq}`);

// A trigger may make a row due unless it waits to retry a message that still waits: a burst of
// rings spends no attempt, and a message the client already took holds nothing up.
const triggerMayMakeDue = or(
  isNull(subs.nextAttemptAt),
  sql`NOT ${waiting(sql`${inbox.seq} = ${subs.attemptSeq}`)}`,
);

const held = (claim: Claim) =>
  and(eq(subs.id, claim.subscriptionId), eq(subs.claimToken, claim.claimToken));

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
            claimToken: null,
            nextAttemptAt: sql`CASE WHEN ${triggerMayMakeDue} THEN now() ELSE ${subs.nextAttemptAt} END`,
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
        .where(and(eq(subs.threadId, threadId), triggerMayMakeDue));
    },

    async markBehindDue() {
      await conn()
        .update(subs)
        .set({ nextAttemptAt: sql`now()` })
        .where(and(triggerMayMakeDue, pendingPastWatermark));
    },

    async dueIds(limit) {
      const rows = await conn()
        .select({ id: subs.id })
        .from(subs)
        .innerJoin(connectedApps, eq(connectedApps.id, subs.connectedAppId))
        .where(and(live, lte(subs.nextAttemptAt, sql`now()`)))
        .orderBy(asc(subs.nextAttemptAt))
        .limit(limit);
      return rows.map(({ id }) => id);
    },

    async claim(id, windowsMs) {
      const claimed = await runInRootDrizzleTransaction(
        db,
        async () => {
          const tx = currentDrizzleDb(db);
          const [locked] = await tx
            .select({ subscription: subs, userId: connectedApps.userId })
            .from(subs)
            .innerJoin(connectedApps, eq(connectedApps.id, subs.connectedAppId))
            .where(and(eq(subs.id, id), live, lte(subs.nextAttemptAt, sql`now()`)))
            .for("update", { of: subs });
          if (!locked) return null;
          let { notifiedSeq, attemptSeq, attempts } = locked.subscription;
          for (;;) {
            // Read under the row's lock, so the head is the current one, never a stale reader's.
            const [head] = await tx
              .select({ seq: inbox.seq })
              .from(inbox)
              .where(
                and(
                  eq(inbox.threadId, locked.subscription.threadId),
                  eq(inbox.intent, "message"),
                  isNull(inbox.deliveredAt),
                  gt(inbox.seq, notifiedSeq),
                ),
              )
              .orderBy(asc(inbox.seq))
              .limit(1);
            if (!head) {
              await tx
                .update(subs)
                .set({ nextAttemptAt: null, claimToken: null })
                .where(eq(subs.id, id));
              return null;
            }
            if (head.seq === attemptSeq && attempts >= windowsMs.length) {
              // The last attempt's worker died before recording it: give the message up unsent.
              notifiedSeq = head.seq;
              attemptSeq = null;
              attempts = 0;
              await tx
                .update(subs)
                .set({ notifiedSeq, attemptSeq, attempts })
                .where(eq(subs.id, id));
              continue;
            }
            const attempt = head.seq === attemptSeq ? attempts + 1 : 1;
            const windowMs = windowsMs[attempt - 1] ?? 0;
            const claimToken = randomUUID();
            await tx
              .update(subs)
              .set({
                attemptSeq: head.seq,
                attempts: attempt,
                claimToken,
                nextAttemptAt: sql`now() + make_interval(secs => ${windowMs / 1000})`,
              })
              .where(eq(subs.id, id));
            return { locked, seq: head.seq, attempt, claimToken };
          }
        },
        { label: "mcp.event-subscription.claim" },
      );
      if (!claimed) return null;
      const { subscription: row, userId } = claimed.locked;
      return {
        subscription: {
          id: row.id,
          connectedAppId: row.connectedAppId,
          grantSid: row.grantSid,
          userId,
          threadId: row.threadId,
          name: row.name,
          arguments: row.arguments as Record<string, unknown>,
          callbackUrl: row.callbackUrl,
          secret: cipher.open(row.secretCiphertext, row.id),
        },
        seq: claimed.seq,
        attempt: claimed.attempt,
        claimToken: claimed.claimToken,
      } satisfies ClaimedAttempt;
    },

    async stillHeld(claim) {
      const [row] = await conn()
        .select({ id: subs.id })
        .from(subs)
        .where(and(held(claim), gt(subs.nextAttemptAt, sql`now()`)))
        .limit(1);
      return row !== undefined;
    },

    async settle(claim) {
      const rows = await conn()
        .update(subs)
        .set({
          notifiedSeq: sql`GREATEST(${subs.notifiedSeq}, ${claim.seq})`,
          attemptSeq: null,
          attempts: 0,
          claimToken: null,
          nextAttemptAt: sql`CASE WHEN ${waiting(sql`${inbox.seq} > GREATEST(${subs.notifiedSeq}, ${claim.seq})`)} THEN now() ELSE NULL END`,
        })
        .where(held(claim))
        .returning({ id: subs.id });
      return rows.length > 0;
    },

    async removeClaimed(claim) {
      await conn().delete(subs).where(held(claim));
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
