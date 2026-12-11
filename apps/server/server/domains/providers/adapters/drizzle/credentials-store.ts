import type { UserId } from "@meridian/contracts";
import type {
  AiProviderId,
  ProviderCredentialId,
  ProviderCredentialKind,
  ProviderRoute,
} from "@meridian/contracts/providers";
import { providerCredentials, providerRouting } from "@meridian/database/schema";
import { and, eq, sql } from "drizzle-orm";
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
        client.select().from(providerCredentials).where(eq(providerCredentials.userId, userId)),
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
            and(eq(providerCredentials.userId, userId), eq(providerCredentials.provider, provider)),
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
          const [deleted] = await tx
            .delete(providerCredentials)
            .where(
              and(
                eq(providerCredentials.userId, userId),
                eq(providerCredentials.provider, provider),
                eq(providerCredentials.kind, "api_key"),
              ),
            )
            .returning();

          const [existingRouting] = await tx
            .select()
            .from(providerRouting)
            .where(and(eq(providerRouting.userId, userId), eq(providerRouting.provider, provider)));

          const previousRoute: ProviderRoute = existingRouting?.route ?? "flow";
          const nextRoute: ProviderRoute = previousRoute === "api_key" ? "flow" : previousRoute;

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
            removed: deleted ? { credential: toCredential(deleted), previousRoute } : null,
          };
        },
      );
    },

    async restoreApiKeyAtomic({
      userId,
      provider,
      ciphertext,
      keyHint,
      status,
      statusReason,
      checkedAt,
      route,
    }) {
      return runInDrizzleTransaction(
        db,
        { label: "providers.restoreApiKey", writeKeys: { accounts: [userId] } },
        async () => {
          const tx = currentDrizzleDb(db);
          const [existing] = await tx
            .select({ id: providerCredentials.id })
            .from(providerCredentials)
            .where(
              and(
                eq(providerCredentials.userId, userId),
                eq(providerCredentials.provider, provider),
                eq(providerCredentials.kind, "api_key"),
              ),
            );
          if (existing) return { ok: false as const, reason: "already_exists" as const };

          const now = new Date();
          const [restored] = await tx
            .insert(providerCredentials)
            .values({
              userId,
              provider,
              kind: "api_key",
              version: 1,
              ciphertext,
              keyHint,
              status,
              statusReason,
              checkedAt,
              createdAt: now,
              updatedAt: now,
            })
            .returning();

          await tx
            .insert(providerRouting)
            .values({ userId, provider, route, updatedAt: now })
            .onConflictDoUpdate({
              target: [providerRouting.userId, providerRouting.provider],
              set: { route, updatedAt: now },
            });

          return { ok: true as const, credential: toCredential(restored), route };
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
              ),
            )
            .returning({ id: providerCredentials.id });
          return updated.length > 0;
        },
      );
    },
  };
}
