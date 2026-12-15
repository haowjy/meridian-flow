import type { UserId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";
import type { Database } from "@meridian/database";
import { connectedApps } from "@meridian/database/schema";
import { and, desc, eq, isNull } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type {
  ConnectedAppRecord,
  ConnectedAppStore,
  VerifyConnectedAppAccessInput,
} from "../../ports/connected-app-store.js";

type ConnectedAppRow = typeof connectedApps.$inferSelect;

const toRecord = (row: ConnectedAppRow): ConnectedAppRecord => ({
  id: row.id,
  userId: row.userId,
  clientId: row.clientId,
  clientLabel: row.clientLabel,
  connectedAt: row.connectedAt,
  lastUsedAt: row.lastUsedAt,
});

export function createDrizzleConnectedAppStore({ db }: { db: Database }): ConnectedAppStore {
  async function findByUserAndClient(
    userId: UserId,
    clientId: string,
  ): Promise<ConnectedAppRow | undefined> {
    const conn = currentDrizzleDb(db);
    const [row] = await conn
      .select()
      .from(connectedApps)
      .where(and(eq(connectedApps.userId, userId), eq(connectedApps.clientId, clientId)))
      .limit(1);
    return row;
  }

  return {
    async listActive(userId: UserId): Promise<ConnectedAppRecord[]> {
      const conn = currentDrizzleDb(db);
      const rows = await conn
        .select()
        .from(connectedApps)
        .where(and(eq(connectedApps.userId, userId), isNull(connectedApps.revokedAt)))
        .orderBy(desc(connectedApps.lastUsedAt));
      return rows.map(toRecord);
    },

    async verifyAndRecordAccess({
      userId,
      clientId,
      clientLabel,
      tokenIssuedAt,
    }: VerifyConnectedAppAccessInput): Promise<{ allowed: boolean }> {
      const conn = currentDrizzleDb(db);
      const now = new Date();
      let existing = await findByUserAndClient(userId, clientId);

      if (!existing) {
        const inserted = await conn
          .insert(connectedApps)
          .values({
            userId,
            clientId,
            clientLabel,
            connectedAt: now,
            lastUsedAt: now,
            revokedAt: null,
          })
          .onConflictDoNothing({ target: [connectedApps.userId, connectedApps.clientId] })
          .returning({ id: connectedApps.id });
        if (inserted.length > 0) return { allowed: true };
        existing = await findByUserAndClient(userId, clientId);
        if (!existing) return { allowed: false };
      }

      if (existing.revokedAt !== null) {
        if (tokenIssuedAt !== null && tokenIssuedAt.getTime() > existing.revokedAt.getTime()) {
          await conn
            .update(connectedApps)
            .set({
              revokedAt: null,
              connectedAt: now,
              lastUsedAt: now,
              clientLabel,
            })
            .where(eq(connectedApps.id, existing.id));
          return { allowed: true };
        }
        return { allowed: false };
      }

      const updated = await conn
        .update(connectedApps)
        .set({
          lastUsedAt: now,
          ...(existing.clientLabel !== clientLabel ? { clientLabel } : {}),
        })
        .where(and(eq(connectedApps.id, existing.id), isNull(connectedApps.revokedAt)))
        .returning({ id: connectedApps.id });
      return { allowed: updated.length > 0 };
    },

    async revoke(userId: UserId, id: ConnectedAppId): Promise<boolean> {
      const conn = currentDrizzleDb(db);
      const updated = await conn
        .update(connectedApps)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(connectedApps.id, id),
            eq(connectedApps.userId, userId),
            isNull(connectedApps.revokedAt),
          ),
        )
        .returning({ id: connectedApps.id });
      return updated.length > 0;
    },
  };
}
