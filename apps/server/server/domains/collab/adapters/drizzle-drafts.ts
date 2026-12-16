import type { Database } from "@meridian/database";
import { drafts, threads } from "@meridian/database/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { draftAudienceSql, draftHandleSql, draftsIdColumn } from "../../../shared/draft-owner.js";
import { currentDrizzleDb, requireWriteKeys } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import type { DraftStore } from "../domain/ports/draft-store.js";

const draftColumns = {
  id: drafts.id,
  projectId: drafts.projectId,
  workId: drafts.workId,
  deletedAt: drafts.deletedAt,
  createdBy: drafts.createdBy,
  createdAt: drafts.createdAt,
};

export function createDrizzleDraftStore(db: Database): DraftStore {
  const tx = () => currentDrizzleDb(db);

  return {
    async ownerOf(draftId) {
      const [found] = await tx()
        .select({
          ...draftColumns,
          handle: draftHandleSql(),
          audience: draftAudienceSql(draftsIdColumn),
        })
        .from(drafts)
        .where(eq(drafts.id, draftId));
      if (!found) return null;
      const { handle, audience, ...draft } = found;
      return { draft, handle, audience: draft.workId ? null : audience };
    },
    async readForWrite(draftId) {
      const [found] = await tx().select(draftColumns).from(drafts).where(eq(drafts.id, draftId));
      if (found) requireWriteKeys({ projects: [found.projectId] });
      return found ?? null;
    },
    async byIds(draftIds) {
      const ids = [...new Set(draftIds)];
      if (ids.length === 0) return [];
      return tx().select(draftColumns).from(drafts).where(inArray(drafts.id, ids));
    },
    async namedBy({ workId, threadIds }) {
      const chatIds = threadIds.filter(isUuid);
      const named = await tx()
        .select({ id: drafts.id })
        .from(drafts)
        .where(eq(drafts.workId, workId))
        .union(
          tx()
            .select({ id: drafts.id })
            .from(threads)
            .innerJoin(drafts, eq(drafts.id, threads.draftId))
            .where(
              chatIds.length
                ? and(
                    inArray(threads.id, chatIds),
                    isNull(drafts.workId),
                    sql`NOT EXISTS (SELECT 1 FROM threads other WHERE other.draft_id = ${draftsIdColumn}
                      AND other.id NOT IN (${sql.join(
                        chatIds.map((id) => sql`${id}::uuid`),
                        sql`, `,
                      )}))`,
                  )
                : sql`false`,
            ),
        );
      return named.flatMap((entry) => (entry.id ? [entry.id] : []));
    },
  };
}
