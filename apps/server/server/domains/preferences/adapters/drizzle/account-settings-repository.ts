import { DEFAULT_ACCOUNT_APPEARANCE } from "@meridian/contracts/preferences";
import type { AccountSettings } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { userPreferences, users } from "@meridian/database/schema";
import { eq, sql } from "drizzle-orm";
import type { AccountSettingsRepository } from "../../ports/account-settings-repository.js";
export function createDrizzleAccountSettingsRepository({
  db,
}: {
  db: Database;
}): AccountSettingsRepository {
  async function read(
    userId: Parameters<AccountSettingsRepository["read"]>[0],
  ): Promise<AccountSettings> {
    const [row] = await db
      .select({ preferences: userPreferences.preferences })
      .from(users)
      .leftJoin(userPreferences, eq(userPreferences.userId, users.id))
      .where(eq(users.id, userId));
    if (!row) throw new Error("Authenticated account not found");
    return { ...DEFAULT_ACCOUNT_APPEARANCE, ...row.preferences };
  }
  return {
    read,
    async update(userId, patch) {
      if (!Object.keys(patch).length) return read(userId);
      const [row] = await db
        .insert(userPreferences)
        .values({ userId, preferences: patch })
        .onConflictDoUpdate({
          target: userPreferences.userId,
          set: {
            preferences: sql`${userPreferences.preferences} || ${JSON.stringify(patch)}::jsonb`,
            updatedAt: new Date(),
          },
        })
        .returning({ preferences: userPreferences.preferences });
      return { ...DEFAULT_ACCOUNT_APPEARANCE, ...row.preferences };
    },
  };
}
