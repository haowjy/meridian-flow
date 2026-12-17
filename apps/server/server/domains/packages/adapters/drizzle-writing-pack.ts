import type { ImportPackageRequest, ImportPackageResponse } from "@meridian/contracts/agents";
import type { UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { users } from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import {
  currentDrizzleDb,
  runDetachedAfterDrizzleCommit,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";

const RETRY_AFTER = 60 * 60 * 1000;

export function createWritingPackInstaller({
  db,
  importPackage,
  onFailure,
}: {
  db: Database;
  importPackage: (userId: string, request: ImportPackageRequest) => Promise<ImportPackageResponse>;
  onFailure: (userId: UserId, error: unknown, code?: string) => void;
}) {
  // Every authenticated request provisions the user; without this, a failed grant would refetch
  // from GitHub on each one and spend the shared rate limit every other Import relies on.
  const failedAt = new Map<UserId, number>();
  return function ensureWritingPack(user: { id: UserId; writingPackGivenAt: string | null }) {
    if (user.writingPackGivenAt !== null) return;
    const userId = user.id;
    const failed = failedAt.get(userId);
    if (failed !== undefined) {
      if (Date.now() - failed < RETRY_AFTER) return;
      failedAt.delete(userId);
    }
    runDetachedAfterDrizzleCommit(async () => {
      try {
        const claimed = await runInDrizzleTransaction(
          db,
          { label: "agent.writing-pack.claim", writeKeys: { accounts: [userId] } },
          async () => {
            const tx = currentDrizzleDb(db);
            const [row] = await tx
              .select({ givenAt: users.writingPackGivenAt })
              .from(users)
              .where(eq(users.id, userId));
            if (!row || row.givenAt !== null) return false;
            await tx
              .update(users)
              .set({ writingPackGivenAt: new Date().toISOString() })
              .where(eq(users.id, userId));
            return true;
          },
        );
        if (!claimed) return;
        const result = await importPackage(userId, {
          url: "https://github.com/haowjy/creative-writing-skills",
          level: "user",
        }).catch((error: unknown) => ({ ok: false as const, thrown: error }));
        if (result.ok) return;
        failedAt.set(userId, Date.now());
        await db.update(users).set({ writingPackGivenAt: null }).where(eq(users.id, userId));
        onFailure(
          userId,
          "thrown" in result ? result.thrown : new Error("Writing pack import failed"),
          "thrown" in result ? undefined : result.error.code,
        );
      } catch (error) {
        onFailure(userId, error);
      }
    });
  };
}
