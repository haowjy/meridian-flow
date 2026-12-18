import type { UserId } from "@meridian/contracts";
import type { ConnectedAppId } from "@meridian/contracts/mcp";
import type { Database } from "@meridian/database";
import { connectedApps } from "@meridian/database/schema";
import { and, desc, eq, isNull, type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import {
  type ConnectedAppRecord,
  type ConnectedAppStore,
  DEFAULT_MCP_CLIENT_LABEL,
  type VerifyConnectedAppAccessInput,
  type VerifyConnectedAppAccessResult,
} from "../../ports/connected-app-store.js";

const LAST_USED_UPDATE_INTERVAL_MS = 60_000;

type ConnectedAppRow = typeof connectedApps.$inferSelect;

/** A grant holds while its app is connected and, for an OAuth grant, its sid is still active. */
export function connectedAppGrantActiveSql(grantSid: SQL | string | null): SQL {
  if (grantSid === null) return sql`${connectedApps.revokedAt} IS NULL`;
  return sql`(${connectedApps.revokedAt} IS NULL AND (${grantSid}::text IS NULL OR ${grantSid}::text = ANY(${connectedApps.activeSids})))`;
}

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
      grantSid,
    }: VerifyConnectedAppAccessInput): Promise<VerifyConnectedAppAccessResult> {
      const conn = currentDrizzleDb(db);
      const now = new Date();
      let existing = await findByUserAndClient(userId, clientId);

      if (!existing) {
        const initialLabel = clientLabel ?? DEFAULT_MCP_CLIENT_LABEL;
        const inserted = await conn
          .insert(connectedApps)
          .values({
            userId,
            clientId,
            clientLabel: initialLabel,
            activeSids: grantSid ? [grantSid] : [],
            revokedSids: [],
            connectedAt: now,
            lastUsedAt: now,
            revokedAt: null,
          })
          .onConflictDoNothing({ target: [connectedApps.userId, connectedApps.clientId] })
          .returning({ id: connectedApps.id });
        const [row] = inserted;
        if (row) return { allowed: true, id: row.id, clientLabel: initialLabel };
        existing = await findByUserAndClient(userId, clientId);
        if (!existing) return { allowed: false };
      }

      if (grantSid !== null && existing.revokedSids.includes(grantSid)) {
        return { allowed: false };
      }

      const nextLabel = clientLabel ?? existing.clientLabel;

      if (existing.revokedAt !== null) {
        if (grantSid === null) {
          return { allowed: false };
        }
        // Guard on the observed revoked_at so a concurrent disconnect wins.
        const reenabled = await conn
          .update(connectedApps)
          .set({
            revokedAt: null,
            activeSids: [grantSid],
            clientLabel: nextLabel,
            connectedAt: now,
            lastUsedAt: now,
          })
          .where(
            and(eq(connectedApps.id, existing.id), eq(connectedApps.revokedAt, existing.revokedAt)),
          )
          .returning({ id: connectedApps.id });
        return reenabled.length > 0
          ? { allowed: true, id: existing.id, clientLabel: nextLabel }
          : { allowed: false };
      }

      const needsSid = grantSid !== null && !existing.activeSids.includes(grantSid);
      const labelChanged = clientLabel !== null && clientLabel !== existing.clientLabel;
      if (
        needsSid ||
        labelChanged ||
        now.getTime() - existing.lastUsedAt.getTime() >= LAST_USED_UPDATE_INTERVAL_MS
      ) {
        const updated = await conn
          .update(connectedApps)
          .set({
            lastUsedAt: now,
            ...(needsSid
              ? {
                  activeSids: sql`CASE WHEN ${grantSid} = ANY(${connectedApps.activeSids}) THEN ${connectedApps.activeSids} ELSE array_append(${connectedApps.activeSids}, ${grantSid}) END`,
                }
              : {}),
            ...(labelChanged ? { clientLabel: nextLabel } : {}),
          })
          .where(and(eq(connectedApps.id, existing.id), isNull(connectedApps.revokedAt)))
          .returning({ id: connectedApps.id });
        return updated.length > 0
          ? { allowed: true, id: existing.id, clientLabel: nextLabel }
          : { allowed: false };
      }

      return { allowed: true, id: existing.id, clientLabel: existing.clientLabel };
    },

    async isGrantActive(id: ConnectedAppId, grantSid: string | null): Promise<boolean> {
      const [row] = await currentDrizzleDb(db)
        .select({ id: connectedApps.id })
        .from(connectedApps)
        .where(and(eq(connectedApps.id, id), connectedAppGrantActiveSql(grantSid)))
        .limit(1);
      return row !== undefined;
    },

    async revoke(userId: UserId, id: ConnectedAppId): Promise<boolean> {
      const conn = currentDrizzleDb(db);
      const updated = await conn
        .update(connectedApps)
        .set({
          revokedAt: new Date(),
          revokedSids: sql`ARRAY(SELECT DISTINCT s FROM unnest(${connectedApps.revokedSids} || ${connectedApps.activeSids}) AS s)`,
          activeSids: [],
        })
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
