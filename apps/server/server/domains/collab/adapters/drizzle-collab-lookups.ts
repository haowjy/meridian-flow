import type { DocumentId, ThreadId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { threads } from "@meridian/database/schema";
import { and, inArray } from "drizzle-orm";

import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { chatVisibleToSql } from "../../../shared/space-visibility.js";
import { loadChatUploadRows, loadDocumentPlacement } from "../../tree/index.js";

export function createDrizzleCollabLookups(db: Database) {
  return {
    async resolveThreadTitles(
      threadIds: readonly string[],
      accountId?: string,
    ): Promise<ReadonlyMap<string, string>> {
      if (!threadIds.length) return new Map();
      const rows = await currentDrizzleDb(db)
        .select({ id: threads.id, title: threads.title })
        .from(threads)
        .where(
          and(
            inArray(threads.id, threadIds as ThreadId[]),
            accountId === undefined
              ? undefined
              : chatVisibleToSql(threads.projectId, accountId, {
                  visibility: threads.visibility,
                  createdByUserId: threads.createdByUserId,
                  draftId: threads.draftId,
                }),
          ),
        );
      return new Map(rows.map((row) => [row.id, row.title]));
    },
    async resolveDocumentFiletype(documentId: string): Promise<string | null> {
      return (
        (await loadDocumentPlacement(currentDrizzleDb(db), documentId as DocumentId))?.fileType ??
        (await loadChatUploadRows(db, { ids: [documentId] }))[0]?.filetype ??
        null
      );
    },
  };
}
