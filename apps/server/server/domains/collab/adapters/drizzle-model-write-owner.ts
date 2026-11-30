import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { ModelEditKey } from "@meridian/contracts/drafts";
import { drafts, threads, threadWorks, works } from "@meridian/database/schema";
import { and, eq, exists } from "drizzle-orm";
import { lineageHasLiveMember } from "../../../shared/draft-owner.js";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";

export async function readModelWriteOwner(
  db: DrizzleDb,
  key: ModelEditKey,
): Promise<ClosedOwnerWhy | "purged" | null> {
  const tx = currentDrizzleDb(db);
  const [row] = await tx
    .select({
      archived: works.archivedAt,
      deleted: works.deletedAt,
      noWork: works.isNoWork,
      lineageLive: lineageHasLiveMember(threads.rootThreadId),
      draft: exists(
        tx.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, threads.draftId)),
      ),
    })
    .from(threads)
    .innerJoin(
      threadWorks,
      and(eq(threadWorks.threadId, threads.id), eq(threadWorks.isPrimary, true)),
    )
    .innerJoin(works, eq(works.id, threadWorks.workId))
    .where(and(eq(threads.id, key.threadId), eq(threads.projectId, key.projectId)));
  if (!row?.draft) return "purged";
  if (row.deleted) return "work_deleted";
  if (row.archived) return "work_archived";
  return row.noWork && !row.lineageLive ? "chat_frozen" : null;
}
