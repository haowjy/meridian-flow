import type { UserId } from "@meridian/contracts";
import type {
  AiProviderId,
  ProviderCredentialId,
  ProviderCredentialKind,
  ProviderRoute,
} from "@meridian/contracts/providers";
import { providerCredentials, providerRouting } from "@meridian/database/schema";
import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import {
  currentDrizzleDb,
  type DrizzleDatabase,
  runInDrizzleTransaction,
} from "../../../../shared/drizzle-transaction.js";
import type {
  ProviderCredentialsStore,
  StoredProviderCredential,
  StoredProviderRouting,
} from "../../ports/credentials-store.js";

function toCredential(row: typeof providerCredentials.$inferSelect): StoredProviderCredential {
  return {
    id: row.id,
    userId: row.userId,
    provider: row.provider,
    kind: row.kind,
    version: row.version,
    ciphertext: row.ciphertext,
    keyHint: row.keyHint,
    metadata: row.metadata ?? null,
    status: row.status,
    statusReason: row.statusReason,
    checkedAt: row.checkedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toRouting(row: typeof providerRouting.$inferSelect): StoredProviderRouting {
  return {
    userId: row.userId,
    provider: row.provider,
    route: row.route,
    updatedAt: row.updatedAt,
  };
}

export function createDrizzleProviderCredentialsStore(
  db: DrizzleDatabase,
): ProviderCredentialsStore {
  return {
    async listForUser(userId: UserId) {
      const client = currentDrizzleDb(db);
      const [credRows, routeRows] = await Promise.all([
        client
          .select()
          .from(providerCredentials)
          .where(
            and(eq(providerCredentials.userId, userId), isNull(providerCredentials.removedAt)),
          ),
        client.select().from(providerRouting).where(eq(providerRouting.userId, userId)),
      ]);
      return {
        credentials: credRows.map(toCredential),
        routings: routeRows.map(toRouting),
      };
    },

    async findForProvider(userId: UserId, provider: AiProviderId) {
      const client = currentDrizzleDb(db);
      const [credRows, routeRows] = await Promise.all([
        client
          .select()
          .from(providerCredentials)
          .where(
            and(
              eq(providerCredentials.userId, userId),
              eq(providerCredentials.provider, provider),
              isNull(providerCredentials.removedAt),
            ),
          ),
        client
          .select()
          .from(providerRouting)
          .where(and(eq(providerRouting.userId, userId), eq(providerRouting.provider, provider))),
      ]);
      return {
        credentials: credRows.map(toCredential),
        routing: routeRows[0] ? toRouting(routeRows[0]) : null,
      };
    },

    async findCredentialById(
      userId: UserId,
      provider: AiProviderId,
      kind: ProviderCredentialKind,
      credentialId: ProviderCredentialId,
    ) {
      const client = currentDrizzleDb(db);
      const rows = await client
        .select()
        .from(providerCredentials)
        .where(
          and(
            eq(providerCredentials.id, credentialId),
            eq(providerCredentials.userId, userId),
            eq(providerCredentials.provider, provider),
            eq(providerCredentials.kind, kind),
            isNull(providerCredentials.removedAt),
          ),
        );
      return rows[0] ? toCredential(rows[0]) : null;
    },

    async saveApiKeyAtomic({ userId, provider, ciphertext, keyHint }) {
      return runInDrizzleTransaction(
        db,
        { label: "providers.saveApiKey", writeKeys: { accounts: [userId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const now = new Date();
          // Purge any soft-deleted key so a fresh add gets a new row id (version 1) and invalidates old Undo tokens.
          await tx
            .delete(providerCredentials)
            .where(
              and(
                eq(providerCredentials.userId, userId),
                eq(providerCredentials.provider, provider),
                eq(providerCredentials.kind, "api_key"),
                isNotNull(providerCredentials.removedAt),
              ),
            );
          const [saved] = await tx
            .insert(providerCredentials)
            .values({
              userId,
              provider,
              kind: "api_key",
              version: 1,
              ciphertext,
              keyHint,
              status: "unchecked",
              statusReason: null,
              checkedAt: null,
              removedAt: null,
              removedFromRoute: null,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoUpdate({
              target: [
                providerCredentials.userId,
                providerCredentials.provider,
                providerCredentials.kind,
              ],
              set: {
                ciphertext,
                keyHint,
                status: "unchecked",
                statusReason: null,
                checkedAt: null,
                removedAt: null,
                removedFromRoute: null,
                version: sql`${providerCredentials.version} + 1`,
                updatedAt: now,
              },
            })
            .returning();

          const [existingRouting] = await tx
            .select()
            .from(providerRouting)
            .where(and(eq(providerRouting.userId, userId), eq(providerRouting.provider, provider)));

          let route: ProviderRoute = existingRouting?.route ?? "flow";
          // Only activate the key on initial add; replacing a paused key keeps the current choice.
          if (saved.version === 1) {
            route = "api_key";
            await tx
              .insert(providerRouting)
              .values({ userId, provider, route, updatedAt: now })
              .onConflictDoUpdate({
                target: [providerRouting.userId, providerRouting.provider],
                set: { route, updatedAt: now },
              });
          }

          return { credential: toCredential(saved), route };
        },
      );
    },

    async deleteApiKeyAtomic(userId: UserId, provider: AiProviderId) {
      return runInDrizzleTransaction(
        db,
        { label: "providers.deleteApiKey", writeKeys: { accounts: [userId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const now = new Date();
          const [existingRouting] = await tx
            .select()
            .from(providerRouting)
            .where(and(eq(providerRouting.userId, userId), eq(providerRouting.provider, provider)));

          const previousRoute: ProviderRoute = existingRouting?.route ?? "flow";
          const nextRoute: ProviderRoute = previousRoute === "api_key" ? "flow" : previousRoute;

          const [removed] = await tx
            .update(providerCredentials)
            .set({
              removedAt: now,
              removedFromRoute: previousRoute,
              updatedAt: now,
            })
            .where(
              and(
                eq(providerCredentials.userId, userId),
                eq(providerCredentials.provider, provider),
                eq(providerCredentials.kind, "api_key"),
                isNull(providerCredentials.removedAt),
              ),
            )
            .returning({ id: providerCredentials.id });

          if (existingRouting && existingRouting.route === "api_key") {
            await tx
              .update(providerRouting)
              .set({ route: nextRoute, updatedAt: now })
              .where(
                and(eq(providerRouting.userId, userId), eq(providerRouting.provider, provider)),
              );
          }

          return {
            route: nextRoute,
            removedCredentialId: removed?.id ?? null,
          };
        },
      );
    },

    async restoreApiKeyAtomic({ userId, provider, credentialId }) {
      return runInDrizzleTransaction(
        db,
        { label: "providers.restoreApiKey", writeKeys: { accounts: [userId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const [existingActive] = await tx
            .select({ id: providerCredentials.id })
            .from(providerCredentials)
            .where(
              and(
                eq(providerCredentials.userId, userId),
                eq(providerCredentials.provider, provider),
                eq(providerCredentials.kind, "api_key"),
                isNull(providerCredentials.removedAt),
              ),
            );
          if (existingActive) return { ok: false as const, reason: "already_exists" as const };

          const [removed] = await tx
            .select()
            .from(providerCredentials)
            .where(
              and(
                eq(providerCredentials.id, credentialId),
                eq(providerCredentials.userId, userId),
                eq(providerCredentials.provider, provider),
                eq(providerCredentials.kind, "api_key"),
                isNotNull(providerCredentials.removedAt),
              ),
            );
          if (!removed) return { ok: false as const, reason: "not_found" as const };

          const now = new Date();
          const restoreRoute: ProviderRoute = removed.removedFromRoute ?? "flow";
          const [restored] = await tx
            .update(providerCredentials)
            .set({
              removedAt: null,
              removedFromRoute: null,
              updatedAt: now,
            })
            .where(eq(providerCredentials.id, removed.id))
            .returning();

          await tx
            .insert(providerRouting)
            .values({ userId, provider, route: restoreRoute, updatedAt: now })
            .onConflictDoUpdate({
              target: [providerRouting.userId, providerRouting.provider],
              set: { route: restoreRoute, updatedAt: now },
            });

          return { ok: true as const, credential: toCredential(restored), route: restoreRoute };
        },
      );
    },

    async setRoutingAtomic(userId: UserId, provider: AiProviderId, route: ProviderRoute) {
      return runInDrizzleTransaction(
        db,
        { label: "providers.setRouting", writeKeys: { accounts: [userId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          if (route === "api_key") {
            const [cred] = await tx
              .select({ id: providerCredentials.id })
              .from(providerCredentials)
              .where(
                and(
                  eq(providerCredentials.userId, userId),
                  eq(providerCredentials.provider, provider),
                  eq(providerCredentials.kind, "api_key"),
                  isNull(providerCredentials.removedAt),
                ),
              );
            if (!cred) return { ok: false as const, reason: "credential_missing" as const };
          }

          const now = new Date();
          await tx
            .insert(providerRouting)
            .values({ userId, provider, route, updatedAt: now })
            .onConflictDoUpdate({
              target: [providerRouting.userId, providerRouting.provider],
              set: { route, updatedAt: now },
            });

          return { ok: true as const, route };
        },
      );
    },

    async updateStatusIfVersion({
      userId,
      credentialId,
      version,
      status,
      statusReason,
      checkedAt,
    }) {
      return runInDrizzleTransaction(
        db,
        { label: "providers.updateStatus", writeKeys: { accounts: [userId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const updated = await tx
            .update(providerCredentials)
            .set({
              status,
              statusReason,
              checkedAt,
              updatedAt: checkedAt,
            })
            .where(
              and(
                eq(providerCredentials.id, credentialId),
                eq(providerCredentials.userId, userId),
                eq(providerCredentials.version, version),
                isNull(providerCredentials.removedAt),
              ),
            )
            .returning({ id: providerCredentials.id });
          return updated.length > 0;
        },
      );
    },

    async purgeRemovedBefore(cutoff: Date) {
      const client = currentDrizzleDb(db);
      const purged = await client
        .delete(providerCredentials)
        .where(lt(providerCredentials.removedAt, cutoff))
        .returning({ id: providerCredentials.id });
      return purged.length;
    },
  };
}
