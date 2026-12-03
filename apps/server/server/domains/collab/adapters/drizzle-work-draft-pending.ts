import type { DocumentId, UserId, WorkId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { drafts, threads, works } from "@meridian/database/schema";
import { and, asc, eq, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { pendingDocuments, pendingFolders } from "../../tree/index.js";
import type { WorkDraftPendingStore } from "../domain/ports/work-draft-pending-store.js";

export function createDrizzleWorkDraftPendingStore(db: Database): WorkDraftPendingStore {
  return {
    async countPendingByOwners({ workIds, rootThreadIds }) {
      if (workIds.length === 0 && rootThreadIds.length === 0) return [];
      const ids = (list: readonly string[]) =>
        sql.join(
          list.map((id) => sql`${id}::uuid`),
          sql`, `,
        );
      const named = sql.join(
        [
          workIds.length
            ? sql`SELECT d.id FROM drafts d WHERE d.work_id IN (${ids(workIds)}) AND d.deleted_at IS NULL`
            : null,
          rootThreadIds.length
            ? sql`SELECT t.draft_id FROM threads t JOIN drafts d ON d.id = t.draft_id
                WHERE t.id IN (${ids(rootThreadIds)}) AND d.work_id IS NULL`
            : null,
        ].filter((clause) => clause !== null),
        sql` UNION `,
      );
      const rows = await currentDrizzleDb(db).execute<{
        draft_id: string;
        project_id: string;
        work_id: string | null;
        root_thread_id: string | null;
        documents: number;
        folders: number;
      }>(sql`
        SELECT b.id AS draft_id, b.project_id::text AS project_id,
               b.work_id::text AS work_id,
               (SELECT t.id::text FROM threads t WHERE t.draft_id = b.id AND b.work_id IS NULL
                 LIMIT 1) AS root_thread_id,
               coalesce(d.count, 0)::int AS documents, coalesce(f.count, 0)::int AS folders
        FROM drafts b
        LEFT JOIN (
          SELECT p.draft_id, count(DISTINCT p.document_id) AS count
          FROM (${pendingDocuments(named)}) p
          JOIN tree_lists l ON l.id = p.list_id JOIN drafts origin ON origin.id = p.draft_id
          WHERE l.project_id = origin.project_id GROUP BY p.draft_id
        ) d ON d.draft_id = b.id
        LEFT JOIN (
          SELECT p.draft_id, count(DISTINCT p.folder_id) AS count
          FROM (${pendingFolders(named)}) p
          JOIN tree_lists l ON l.id = p.list_id JOIN drafts origin ON origin.id = p.draft_id
          WHERE l.project_id = origin.project_id GROUP BY p.draft_id
        ) f ON f.draft_id = b.id
        WHERE b.id IN (${named})`);
      return rows.map((row) => ({
        draftId: row.draft_id,
        projectId: row.project_id,
        workId: row.work_id,
        rootThreadId: row.root_thread_id,
        documents: Number(row.documents),
        folders: Number(row.folders),
      }));
    },
    async countPendingInProject(projectId, accountId) {
      const [row] = await currentDrizzleDb(db)
        .select({ count: sql<number>`coalesce(sum(${drafts.pendingDocumentCount}), 0)::int` })
        .from(drafts)
        .where(
          and(
            eq(drafts.projectId, projectId),
            or(
              isNotNull(drafts.workId),
              sql`exists (select 1 from ${threads} where ${threads.draftId} = ${drafts.id}
            and (${threads.visibility} = 'space' or ${threads.createdByUserId} = ${accountId}))`,
            ),
          ),
        );
      return row?.count ?? 0;
    },
    async listDraftsChangingDocument({ projectId, documentId }) {
      const tx = currentDrizzleDb(db);
      const inProject = sql`SELECT b.id FROM drafts b WHERE b.project_id = ${projectId}::uuid`;
      const lineageRoot = alias(threads, "lineage_root");
      const rows = await tx
        .select({
          draftId: drafts.id,
          originWorkId: works.id,
          originRootThreadId: lineageRoot.id,
          workName: works.name,
          isNoWork: works.isNoWork,
          rootTitle: lineageRoot.title,
        })
        .from(drafts)
        .leftJoin(works, eq(works.id, drafts.workId))
        .leftJoin(lineageRoot, and(eq(lineageRoot.draftId, drafts.id), isNull(drafts.workId)))
        .where(
          and(
            eq(drafts.projectId, projectId),
            isNull(drafts.deletedAt),
            isNull(works.deletedAt),
            or(isNotNull(works.id), isNotNull(lineageRoot.id)),
            sql`${drafts.id} in (SELECT p.draft_id FROM (${pendingDocuments(inProject, documentId as DocumentId)}) p)`,
          ),
        )
        .orderBy(asc(drafts.createdAt), asc(drafts.id));
      return rows.map((row) => ({
        draftId: row.draftId,
        originWorkId: row.originWorkId,
        originRootThreadId: row.originRootThreadId,
        originLabel: row.originWorkId ? (row.isNoWork ? null : row.workName) : row.rootTitle,
      }));
    },
    async listDraftTextChanges(draftId, documentIds, lists) {
      if (lists?.length === 0) return [];
      const inLists = lists
        ? sql`AND EXISTS (SELECT 1 FROM tree_node_ids n WHERE n.id = f.document_id AND n.list_id IN (${sql.join(
            lists.map((id) => sql`${id}::uuid`),
            sql`, `,
          )}))`
        : sql``;
      const only = documentIds?.length
        ? sql`AND f.document_id IN (${sql.join(
            documentIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})`
        : documentIds
          ? sql`AND false`
          : sql``;
      const rows = await currentDrizzleDb(db).execute<{
        document_id: string;
        checked_at: Date | string;
        live_version: Uint8Array | null;
        writer_wrote: boolean;
        change_count: number;
        chats: string[] | null;
      }>(sql`
        SELECT f.document_id::text AS document_id, f.checked_at, f.live_version, f.writer_wrote, f.change_count,
          (SELECT array_agg(DISTINCT e.thread_id::text) FROM document_edits e
            JOIN document_edit_parts p ON p.edit_id = e.id
            WHERE e.document_id = f.document_id AND e.thread_id IS NOT NULL
              AND p.origin->>'kind' = 'fork' AND p.origin->>'draftId' = f.draft_id) AS chats
        FROM document_forks f
        WHERE f.draft_id = ${draftId} AND f.pending ${only} ${inLists}
        ORDER BY f.document_id`);
      return rows.map((row) => ({
        documentId: row.document_id as DocumentId,
        draftId,
        updatedAt: new Date(row.checked_at),
        liveVersion: row.live_version ? Buffer.from(row.live_version).toString("base64") : null,
        writers: { threadIds: row.chats ?? [], unattributed: row.writer_wrote },
        changeCount: row.change_count,
      }));
    },
  };
}

/** The stored rollups count the origin list only; foreign lists depend on who is asking. */
export async function readableDraftCounts(
  db: Database,
  workIds: readonly WorkId[],
  actor: UserId,
  options: { activeOnly?: boolean } = {},
) {
  if (!workIds.length) return [];
  const ids = sql.join(
    workIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const named = sql`SELECT id FROM named`;
  return currentDrizzleDb(db).execute<{
    draft_id: string;
    work_id: WorkId;
    documents: number;
    folders: number;
  }>(sql`
    WITH named AS (
      SELECT d.id, d.project_id, d.work_id FROM drafts d
      JOIN works w ON w.id = d.work_id
      JOIN projects origin ON origin.id = d.project_id
      JOIN space_members member ON member.space_id = origin.id AND member.user_id = ${actor}::uuid
      WHERE d.work_id IN (${ids}) AND d.deleted_at IS NULL AND origin.deleted_at IS NULL
      ${options.activeOnly ? sql`AND w.archived_at IS NULL AND w.deleted_at IS NULL` : sql``}
    )
    SELECT p.draft_id, d.work_id, sum(p.documents)::int AS documents, sum(p.folders)::int AS folders
    FROM (
      SELECT draft_id, list_id, count(*) AS documents, 0 AS folders
      FROM (${pendingDocuments(named)}) docs GROUP BY draft_id, list_id
      UNION ALL
      SELECT draft_id, list_id, 0 AS documents, count(*) AS folders
      FROM (${pendingFolders(named)}) dirs GROUP BY draft_id, list_id
    ) p JOIN named d ON d.id = p.draft_id
    JOIN tree_lists l ON l.id = p.list_id
    JOIN projects s ON s.id = l.project_id
    JOIN space_members member ON member.space_id = s.id AND member.user_id = ${actor}::uuid
    WHERE s.deleted_at IS NULL AND (
      s.id = d.project_id OR EXISTS (
        SELECT 1 FROM space_mounts m JOIN tree_nodes n ON n.id = m.node_id
        WHERE m.space_id = d.project_id AND m.target_space_id = s.id
          AND n.trash_record IS NULL AND n.kind = 'mount' AND n.segment IS NOT NULL
      )
    )
    GROUP BY p.draft_id, d.work_id`);
}
