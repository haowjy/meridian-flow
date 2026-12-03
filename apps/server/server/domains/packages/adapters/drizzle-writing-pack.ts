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
import type { PackageFetcher } from "../ports/package-fetcher.js";
import { createBundlePackageFetcher, writingPackSource } from "./bundle-package-fetcher.js";

export function createWritingPackInstaller({
  db,
  importPackage,
  onFailure,
}: {
  db: Database;
  importPackage: (
    userId: string,
    request: ImportPackageRequest,
    fetcher: PackageFetcher,
  ) => Promise<ImportPackageResponse>;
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
        const result = await importPackage(
          userId,
          { ...writingPackSource, level: "user" },
          createBundlePackageFetcher(),
        );
        if (!result.ok)
          onFailure(userId, new Error(`${result.error.code}: ${result.error.message}`));
      } catch (error) {
        onFailure(userId, error);
      }
    });
  };
}
