import type { Database } from "@meridian/database";
import { drafts } from "@meridian/database/schema";
import { eq, inArray } from "drizzle-orm";
import { draftHandleSql } from "../../../shared/draft-owner.js";
import { currentDrizzleDb, requireWriteKeys } from "../../../shared/drizzle-transaction.js";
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
        })
        .from(drafts)
        .where(eq(drafts.id, draftId));
      if (!found) return null;
      const { handle, ...draft } = found;
      return { draft, handle };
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
    async namedBy({ workId }) {
      const named = await tx()
        .select({ id: drafts.id })
        .from(drafts)
        .where(eq(drafts.workId, workId));
      return named.map((entry) => entry.id);
    },
  };
}
