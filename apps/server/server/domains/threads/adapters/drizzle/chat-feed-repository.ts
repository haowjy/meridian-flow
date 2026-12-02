import { sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import type { ProjectChatFeedRepository } from "../../ports/repositories.js";
import {
  chatFeedRowsSql,
  mapProjectChatRow,
  type ProjectChatSqlRow,
} from "./visible-conversation-sql.js";

export function createDrizzleProjectChatFeedRepository(
  db: DrizzleDatabase,
): ProjectChatFeedRepository {
  return {
    async queryPage(input) {
      const cursorActivity = input.after?.sortAt ?? null;
      const cursorThreadId = input.after?.threadId ?? null;
      const searchPattern = input.search
        ? `%${input.search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
        : null;
      const candidates = sql`
        SELECT t.id AS thread_id
        FROM threads t
        JOIN projects p ON p.id = t.project_id AND p.deleted_at IS NULL
        JOIN space_members sm ON sm.space_id = p.id AND sm.user_id = ${input.userId}::uuid
        LEFT JOIN thread_user_state tus
          ON tus.thread_id = t.id AND tus.user_id = ${input.userId}::uuid
        WHERE t.project_id = ${input.projectId}::uuid
          AND (t.visibility = 'space' OR t.created_by_user_id = ${input.userId}::uuid)
          AND t.kind = 'primary'
          AND t.deleted_at IS NULL
          AND (NOT ${input.favorite} OR COALESCE(tus.is_favorite, false))
          AND (${input.workId}::uuid IS NULL OR EXISTS (
            SELECT 1 FROM thread_works matched_tw
            WHERE matched_tw.thread_id = t.id AND matched_tw.work_id = ${input.workId}::uuid
          ))
          AND (${searchPattern}::text IS NULL OR t.title ILIKE ${searchPattern} ESCAPE '\\')
          AND (${cursorActivity}::text IS NULL OR
            (t.last_activity_at, t.id) <
            (${cursorActivity}::timestamptz, ${cursorThreadId}::uuid))
        ORDER BY t.last_activity_at DESC, t.id DESC
        LIMIT ${input.limit}
      `;
      const rows = await currentDrizzleDb(db).execute(
        chatFeedRowsSql({ candidates, userId: input.userId }),
      );
      return Array.from(rows as unknown as Iterable<ProjectChatSqlRow>).map(mapProjectChatRow);
    },
  };
}
