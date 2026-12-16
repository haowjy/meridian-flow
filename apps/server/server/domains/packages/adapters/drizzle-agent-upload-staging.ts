import type { Database } from "@meridian/database";
import { agentUploadStaging as uploads } from "@meridian/database/schema";
import { and, eq, gt, lte } from "drizzle-orm";

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export function createAgentUploadStaging(db: Database) {
  return {
    async keep(accountId: string, digest: string, bytes: Buffer) {
      const expiresAt = new Date(Date.now() + RETENTION_MS);
      await db
        .insert(uploads)
        .values({ accountId, digest, bytes, expiresAt })
        .onConflictDoUpdate({
          target: [uploads.accountId, uploads.digest],
          set: { expiresAt },
        });
    },
    async read(accountId: string, digest: string) {
      const [row] = await db
        .select({ bytes: uploads.bytes })
        .from(uploads)
        .where(
          and(
            eq(uploads.accountId, accountId),
            eq(uploads.digest, digest),
            gt(uploads.expiresAt, new Date()),
          ),
        );
      return row?.bytes;
    },
    async purge() {
      const rows = await db
        .delete(uploads)
        .where(lte(uploads.expiresAt, new Date()))
        .returning({ digest: uploads.digest });
      return rows.length;
    },
  };
}
