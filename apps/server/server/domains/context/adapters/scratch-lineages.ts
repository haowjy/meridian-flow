import type { Database } from "@meridian/database";
import { threads } from "@meridian/database/schema";
import { and, eq, type SQL } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { ScratchLineage, ScratchLineages } from "../../tree/index.js";

export function createDrizzleScratchLineages(db: Database): ScratchLineages {
  async function roots(projectId: string, constraint: SQL | undefined): Promise<ScratchLineage[]> {
    const rows = await currentDrizzleDb(db)
      .select({
        projectId: threads.projectId,
        rootThreadId: threads.id,
        rootThreadRef: threads.ref,
        title: threads.title,
      })
      .from(threads)
      .where(
        and(eq(threads.projectId, projectId), eq(threads.rootThreadId, threads.id), constraint),
      );
    return rows.flatMap((row) =>
      row.rootThreadRef ? [{ ...row, rootThreadRef: row.rootThreadRef }] : [],
    );
  }
  const byId = async (projectId: string, rootThreadId: string) =>
    (await roots(projectId, eq(threads.id, rootThreadId)))[0] ?? null;
  return {
    byId,
    async byRef(projectId, ref) {
      return (await roots(projectId, eq(threads.ref, ref)))[0] ?? null;
    },
    async rootForThreadRef(projectId, ref) {
      const [member] = await currentDrizzleDb(db)
        .select({ rootThreadId: threads.rootThreadId })
        .from(threads)
        .where(and(eq(threads.projectId, projectId), eq(threads.ref, ref)))
        .limit(1);
      return member ? byId(projectId, member.rootThreadId) : null;
    },
  };
}
