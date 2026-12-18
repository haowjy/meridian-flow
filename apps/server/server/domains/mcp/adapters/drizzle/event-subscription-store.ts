import type { ThreadId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";
import type { Database } from "@meridian/database";
import {
  connectedApps,
  mcpEventSubscriptions,
  threadInboxMessages,
} from "@meridian/database/schema";
import { and, eq, gt, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type { SecretCipher } from "../../../../shared/secret-cipher.js";
import type {
  EventSubscription,
  EventSubscriptionStore,
} from "../../ports/event-subscription-store.js";
import { connectedAppGrantActiveSql } from "./connected-app-store.js";

type Row = typeof mcpEventSubscriptions.$inferSelect;

export function createDrizzleEventSubscriptionStore({
  db,
  cipher,
}: {
  db: Database;
  cipher: SecretCipher;
}): EventSubscriptionStore {
  const conn = () => currentDrizzleDb(db);
  const toSubscription = (row: Row): EventSubscription => ({
    id: row.id,
    connectedAppId: row.connectedAppId,
    threadId: row.threadId,
    name: row.name,
    arguments: row.arguments as Record<string, unknown>,
    callbackUrl: row.callbackUrl,
    secret: cipher.open(row.secretCiphertext, row.id),
    refreshBefore: row.refreshBefore,
    notifiedSeq: row.notifiedSeq,
    failedAttempts: row.failedAttempts,
  });
  // Expired subscriptions and ones whose grant was disconnected never ring.
  const live = and(
    gt(mcpEventSubscriptions.refreshBefore, sql`now()`),
    connectedAppGrantActiveSql(sql`${mcpEventSubscriptions.grantSid}`),
  );
  const selectLive = () =>
    conn()
      .select({ subscription: mcpEventSubscriptions })
      .from(mcpEventSubscriptions)
      .innerJoin(connectedApps, eq(connectedApps.id, mcpEventSubscriptions.connectedAppId));

  return {
    async hasVerifiedCallback(connectedAppId: ConnectedAppId, callbackUrl: string) {
      const [row] = await selectLive()
        .where(
          and(
            live,
            eq(mcpEventSubscriptions.connectedAppId, connectedAppId),
            eq(mcpEventSubscriptions.callbackUrl, callbackUrl),
          ),
        )
        .limit(1);
      return row !== undefined;
    },

    async upsert(input) {
      const secretCiphertext = cipher.seal(input.secret, input.id);
      const [row] = await conn()
        .insert(mcpEventSubscriptions)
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
        })
        .onConflictDoUpdate({
          target: mcpEventSubscriptions.id,
          set: {
            grantSid: input.grantSid,
            threadId: input.threadId,
            secretCiphertext,
            refreshBefore: input.refreshBefore,
            failedAttempts: 0,
          },
        })
        .returning({ notifiedSeq: mcpEventSubscriptions.notifiedSeq });
      if (!row) throw new Error(`Event subscription upsert lost its row: ${input.id}`);
      return row;
    },

    async remove(id) {
      await conn().delete(mcpEventSubscriptions).where(eq(mcpEventSubscriptions.id, id));
    },

    async liveForThread(threadId: ThreadId) {
      const rows = await selectLive().where(
        and(live, eq(mcpEventSubscriptions.threadId, threadId)),
      );
      return rows.map(({ subscription }) => toSubscription(subscription));
    },

    async behind(limit) {
      const rows = await selectLive()
        .where(
          and(
            live,
            sql`EXISTS (
              SELECT 1 FROM ${threadInboxMessages}
              WHERE ${threadInboxMessages.threadId} = ${mcpEventSubscriptions.threadId}
                AND ${threadInboxMessages.intent} = 'message'
                AND ${threadInboxMessages.deliveredAt} IS NULL
                AND ${threadInboxMessages.seq} > ${mcpEventSubscriptions.notifiedSeq}
            )`,
          ),
        )
        .limit(limit);
      return rows.map(({ subscription }) => toSubscription(subscription));
    },

    async recordRing(id, outcome) {
      const advance = {
        notifiedSeq: sql`GREATEST(${mcpEventSubscriptions.notifiedSeq}, ${outcome.seq})`,
        failedAttempts: 0,
      };
      if (outcome.kind !== "failed") {
        await conn()
          .update(mcpEventSubscriptions)
          .set(advance)
          .where(eq(mcpEventSubscriptions.id, id));
        return;
      }
      // A ring that keeps failing is given up on: the message still waits for the next tool call.
      await conn()
        .update(mcpEventSubscriptions)
        .set({
          notifiedSeq: sql`CASE WHEN ${mcpEventSubscriptions.failedAttempts} + 1 >= ${outcome.maxAttempts}
            THEN GREATEST(${mcpEventSubscriptions.notifiedSeq}, ${outcome.seq})
            ELSE ${mcpEventSubscriptions.notifiedSeq} END`,
          failedAttempts: sql`CASE WHEN ${mcpEventSubscriptions.failedAttempts} + 1 >= ${outcome.maxAttempts}
            THEN 0 ELSE ${mcpEventSubscriptions.failedAttempts} + 1 END`,
        })
        .where(eq(mcpEventSubscriptions.id, id));
    },

    async purgeExpired() {
      const rows = await conn()
        .delete(mcpEventSubscriptions)
        .where(sql`${mcpEventSubscriptions.refreshBefore} <= now()`)
        .returning({ id: mcpEventSubscriptions.id });
      return rows.length;
    },
  };
}
