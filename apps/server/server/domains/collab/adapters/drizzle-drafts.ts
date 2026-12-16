import type { DraftOwner } from "@meridian/contracts";
import type { Database } from "@meridian/database";
import { drafts, threads } from "@meridian/database/schema";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  draftAudienceSql,
  draftOfOwnerSql,
  draftOwnerSql,
  draftsIdColumn,
  ownerOfColumns,
} from "../../../shared/draft-owner.js";
import { currentDrizzleDb, requireWriteKeys } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import type { WorkProjectionMutation } from "../../projects/index.js";
import type { Draft, DraftStore, DraftWriteBoundary } from "../domain/ports/draft-store.js";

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
    async ofOwner(owner: DraftOwner): Promise<Draft | null> {
      if (!isUuid(owner.kind === "work" ? owner.workId : owner.rootThreadId)) return null;
      const [found] = await tx()
        .select(draftColumns)
        .from(drafts)
        .where(eq(drafts.id, draftOfOwnerSql(owner)));
      return found ?? null;
    },
    async ownerOf(draftId) {
      const owner = draftOwnerSql();
      const [found] = await tx()
        .select({
          ...draftColumns,
          ownerWorkId: owner.workId,
          ownerRootThreadId: owner.rootThreadId,
          handle: owner.handle,
          audience: draftAudienceSql(draftsIdColumn),
        })
        .from(drafts)
        .where(eq(drafts.id, draftId));
      if (!found) return null;
      const { handle, audience, ownerWorkId, ownerRootThreadId, ...draft } = found;
      return {
        draft,
        owner: ownerOfColumns({
          projectId: draft.projectId,
          workId: ownerWorkId,
          rootThreadId: ownerRootThreadId,
        }),
        handle,
        audience: draft.workId ? null : audience,
      };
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
    async namedBy({ workId, lineageRootIds }) {
      const roots = lineageRootIds.filter(isUuid);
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
              roots.length
                ? and(
                    inArray(threads.id, roots),
                    isNull(drafts.workId),
                    sql`NOT EXISTS (SELECT 1 FROM threads other WHERE other.draft_id = ${drafts.id}
                      AND other.id NOT IN (${sql.join(
                        roots.map((root) => sql`${root}::uuid`),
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

export function createDrizzleDraftWriteBoundary(
  works: Pick<WorkProjectionMutation, "prepareWrite">,
): DraftWriteBoundary {
  return {
    async withDraftOwnerForWrite(owner, operation, options) {
      await works.prepareWrite(
        owner.kind === "work" ? { works: [owner.workId] } : { lineages: [owner.rootThreadId] },
        options,
      );
      return operation();
    },
  };
}
