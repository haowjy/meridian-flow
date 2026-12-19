import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { users } from "@meridian/database/schema";
import { eq, or, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import { createPersonalSpace } from "../../../../shared/personal-space.js";
import { isUuid } from "../../../../shared/uuid.js";
import {
  AccountLinkConflictError,
  type EnsureUserInput,
  type ProvisionedUser,
  type UserRepository,
} from "../../ports/user-repository.js";

export interface DrizzleUserRepositoryDeps {
  db: Database;
}

export function createDrizzleUserRepository(deps: DrizzleUserRepositoryDeps): UserRepository {
  const { db } = deps;

  return {
    async findByExternalId(externalId: string): Promise<{ id: UserId } | null> {
      const [row] = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.externalId, externalId))
        .limit(1);
      return row ? { id: row.id as UserId } : null;
    },
    async findOnboardedAt(userId: UserId): Promise<string | null> {
      const [row] = await currentDrizzleDb(db)
        .select({ onboardedAt: users.onboardedAt })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      return row?.onboardedAt ?? null;
    },
    async markOnboarded(userId: UserId, at = new Date().toISOString()): Promise<string> {
      const [updated] = await currentDrizzleDb(db)
        .update(users)
        .set({ onboardedAt: sql`coalesce(${users.onboardedAt}, ${at})`, updatedAt: at })
        .where(eq(users.id, userId))
        .returning({ onboardedAt: users.onboardedAt });
      if (!updated?.onboardedAt) {
        throw new Error(`User ${userId} not found while marking onboarded`);
      }
      return updated.onboardedAt;
    },
    async clearOnboarded(identifier: string): Promise<{ userId: UserId; email: string } | null> {
      const trimmed = identifier.trim();
      if (!trimmed) return null;
      const predicate = isUuid(trimmed)
        ? eq(users.id, trimmed)
        : or(eq(users.email, trimmed), eq(users.externalId, trimmed));
      const [updated] = await currentDrizzleDb(db)
        .update(users)
        .set({ onboardedAt: null, updatedAt: new Date().toISOString() })
        .where(predicate)
        .returning({ id: users.id, email: users.email });
      return updated ? { userId: updated.id as UserId, email: updated.email } : null;
    },
    async ensureUser(input: EnsureUserInput): Promise<ProvisionedUser> {
      // Never SET users.email on a no-change update; FOR UPDATE queues behind FK key-share locks
      const [current] = await db
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          avatarUrl: users.avatarUrl,
          writingPackGivenAt: users.writingPackGivenAt,
          onboardedAt: users.onboardedAt,
        })
        .from(users)
        .where(eq(users.externalId, input.externalId))
        .limit(1);
      if (current?.email === input.email) {
        if (current.name !== input.name || current.avatarUrl !== input.avatarUrl) {
          await db
            .update(users)
            .set({
              name: input.name,
              avatarUrl: input.avatarUrl,
              updatedAt: new Date().toISOString(),
            })
            .where(eq(users.id, current.id));
        }
        return {
          id: current.id as UserId,
          writingPackGivenAt: current.writingPackGivenAt,
          onboardedAt: current.onboardedAt,
          created: false,
        };
      }

      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`auth-email:${input.email}`}, 0))`,
        );

        const [emailOwner] = await tx
          .select({ externalId: users.externalId })
          .from(users)
          .where(eq(users.email, input.email))
          .limit(1);
        if (emailOwner && emailOwner.externalId !== input.externalId) {
          throw new AccountLinkConflictError();
        }

        const now = new Date().toISOString();
        const profile = {
          email: input.email,
          name: input.name,
          avatarUrl: input.avatarUrl,
          updatedAt: now,
        };
        const selection = {
          id: users.id,
          writingPackGivenAt: users.writingPackGivenAt,
          onboardedAt: users.onboardedAt,
        };
        const [created] = await tx
          .insert(users)
          .values({ externalId: input.externalId, ...profile })
          .onConflictDoNothing({ target: users.externalId })
          .returning(selection);
        if (created) {
          await createPersonalSpace(tx, created.id);
          return { ...created, created: true };
        }

        const [updated] = await tx
          .update(users)
          .set(profile)
          .where(eq(users.externalId, input.externalId))
          .returning(selection);
        if (!updated) throw new Error("User provisioning did not return an internal user id");
        return { ...updated, created: false };
      });
    },
  };
}
