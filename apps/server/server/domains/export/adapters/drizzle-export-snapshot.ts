import type { ProjectId } from "@meridian/contracts";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { linkAheadRefs, threads, works } from "@meridian/database/schema";
import { and, eq, isNull, or } from "drizzle-orm";
import {
  currentDrizzleDb,
  runInRootDrizzleReadSnapshot,
} from "../../../shared/drizzle-transaction.js";
import { chatVisibleToSql, workVisibleToSql } from "../../../shared/space-visibility.js";
import { sourceAuthority } from "../../tree/index.js";
import type { ExportSnapshotStore, ExportSourceRoot } from "../ports/export-snapshot.js";
import { loadLiveProjectExportEntries } from "./export-inventory.js";

export function createDrizzleExportSnapshotStore(db: Database): ExportSnapshotStore {
  return {
    read: (projectId, accountId) =>
      runInRootDrizzleReadSnapshot(db, async () => {
        const { documents, folders } = await loadLiveProjectExportEntries(db, projectId, accountId);
        const settlements = await currentDrizzleDb(db)
          .select({
            id: linkAheadRefs.aheadId,
            documentId: linkAheadRefs.settledDocumentId,
            scheme: linkAheadRefs.mount,
            workId: linkAheadRefs.workId,
            rootThreadId: linkAheadRefs.rootThreadId,
            workName: works.name,
            workHandle: works.handle,
            noWork: works.isNoWork,
            workDeleted: works.deletedAt,
            chatTitle: threads.title,
            rootThreadRef: threads.ref,
          })
          .from(linkAheadRefs)
          .leftJoin(works, eq(linkAheadRefs.workId, works.id))
          .leftJoin(threads, eq(linkAheadRefs.rootThreadId, threads.id))
          .where(
            and(
              eq(linkAheadRefs.projectId, projectId as ProjectId),
              or(
                isNull(linkAheadRefs.rootThreadId),
                chatVisibleToSql(linkAheadRefs.projectId, accountId, {
                  visibility: threads.visibility,
                  createdByUserId: threads.createdByUserId,
                  draftId: threads.draftId,
                }),
              ),
              or(
                isNull(linkAheadRefs.workId),
                eq(works.isNoWork, true),
                workVisibleToSql(linkAheadRefs.projectId, accountId),
              ),
            ),
          );
        const sources: ExportSourceRoot[] = settlements.flatMap((row) => {
          if (
            row.documentId ||
            (row.scheme !== "scratch" && row.scheme !== "uploads") ||
            row.workDeleted
          )
            return [];
          try {
            const uri = sourceAddress(
              row.scheme,
              "",
              sourceAuthority(
                row.scheme,
                row.workId,
                row.noWork ? null : row.workHandle,
                row.rootThreadRef,
              ),
            ).normalized;
            return [
              {
                uri,
                scheme: row.scheme,
                workId: row.noWork ? null : row.workId,
                workName: row.workName,
                rootThreadId: row.rootThreadId,
                chatTitle: row.chatTitle,
              },
            ];
          } catch {
            return [];
          }
        });
        return {
          folders,
          sources,
          settlements: new Map(
            settlements.flatMap((row) => (row.documentId ? [[row.id, row.documentId]] : [])),
          ),
          documents: documents.map(({ address, ...row }) => ({
            ...row,
            uri: address.uri,
            path: address.path,
            scheme: address.scheme,
            workId: address.workId,
            rootThreadId: address.rootThreadId ?? null,
          })),
        };
      }),
  };
}
