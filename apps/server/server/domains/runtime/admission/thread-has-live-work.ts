import type { ThreadId } from "@meridian/contracts/runtime";
import { threadWorks, works } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";

export async function threadHasLiveWork(db: DrizzleDb, threadId: ThreadId): Promise<boolean> {
  const [work] = await currentDrizzleDb(db)
    .select({ deletedAt: works.deletedAt })
    .from(threadWorks)
    .innerJoin(works, eq(works.id, threadWorks.workId))
    .where(and(eq(threadWorks.threadId, threadId), eq(threadWorks.isPrimary, true)));
  return !!work && work.deletedAt === null;
}
