import { type SQL, sql } from "drizzle-orm";
import { chatVisibleToSql } from "../../../../shared/space-visibility.js";
import { visibleMcpChangeLogSql } from "./visible-conversation-sql.js";

export function workAssociationCandidatesSql(input: {
  projectId: string;
  workId: string;
  sortColumn: SQL;
  afterSortAt: string | null;
  afterThreadId: string | null;
  limit: number;
  actorUserId?: string;
}): SQL {
  return sql`
    SELECT t.id AS thread_id
    FROM threads t
    JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
    JOIN thread_works matched_tw
      ON matched_tw.thread_id = t.id AND matched_tw.work_id = ${input.workId}::uuid
    WHERE t.project_id = ${input.projectId}::uuid
      ${
        input.actorUserId === undefined
          ? sql``
          : sql`AND ${chatVisibleToSql(sql`p.id`, input.actorUserId, {
              visibility: sql`t.visibility`,
              createdByUserId: sql`t.created_by_user_id`,
              draftId: sql`t.draft_id`,
            })}`
      }
      AND t.kind = 'primary' AND t.deleted_at IS NULL
      AND ${visibleMcpChangeLogSql()}
      AND (${input.afterSortAt}::text IS NULL OR
        (${input.sortColumn}, t.id) < (${input.afterSortAt}::timestamptz, ${input.afterThreadId}::uuid))
    ORDER BY ${input.sortColumn} DESC, t.id DESC
    LIMIT ${input.limit}
  `;
}
