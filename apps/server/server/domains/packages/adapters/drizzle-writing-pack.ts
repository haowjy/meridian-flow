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

export function createWritingPackInstaller({
  db,
  importPackage,
  onFailure,
}: {
  db: Database;
  importPackage: (userId: string, request: ImportPackageRequest) => Promise<ImportPackageResponse>;
  onFailure: (userId: UserId, error: unknown) => void;
}) {
  return function ensureWritingPack(user: { id: UserId; writingPackGivenAt: string | null }) {
    if (user.writingPackGivenAt !== null) return;
    const userId = user.id;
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
        // The pack comes from GitHub; release the claim so the next sign-in tries again.
        await db.update(users).set({ writingPackGivenAt: null }).where(eq(users.id, userId));
        onFailure(
          userId,
          "thrown" in result
            ? result.thrown
            : new Error(`${result.error.code}: ${result.error.message}`),
        );
      } catch (error) {
        onFailure(userId, error);
      }
    });
  };
}
