import type { ThreadId } from "@meridian/contracts/runtime";
import { NEUTRAL_CHAT_STATE } from "@meridian/contracts/threads";
import { sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import type { ChatStateReader, ProjectChatFeedRepository } from "../../ports/repositories.js";
import { createDrizzleChatStateReader } from "./chat-state-reader.js";
import {
  chatFeedRowsSql,
  mapProjectChatRow,
  type ProjectChatSqlRow,
} from "./visible-conversation-sql.js";

export function createDrizzleProjectChatFeedRepository(
  db: DrizzleDatabase,
  chatStateReader: ChatStateReader = createDrizzleChatStateReader(db),
): ProjectChatFeedRepository {
  return {
    async queryPage(input) {
      const cursorActivity = input.after?.sortAt ?? null;
      const cursorThreadId = input.after?.threadId ?? null;
      const cursorFavorite = input.after?.isFavorite ?? null;
      const pinnedFirst = input.pinnedFirst ?? false;
      const excludeWorkId = input.excludeWorkId ?? null;
      const noWork = input.noWork ?? false;
      const searchPattern = input.search
        ? `%${input.search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
        : null;
      const workFilter =
        input.workId && noWork
          ? sql`(EXISTS (
              SELECT 1 FROM thread_works matched_tw
              WHERE matched_tw.thread_id = t.id AND matched_tw.work_id = ${input.workId}::uuid
            ) OR NOT EXISTS (
              SELECT 1 FROM thread_works matched_tw
              WHERE matched_tw.thread_id = t.id AND matched_tw.is_primary = true
            ))`
          : excludeWorkId && noWork
            ? sql`EXISTS (
                SELECT 1 FROM thread_works matched_tw
                WHERE matched_tw.thread_id = t.id
                  AND matched_tw.is_primary = true
                  AND matched_tw.work_id <> ${excludeWorkId}::uuid
              )`
            : noWork
              ? sql`NOT EXISTS (
                  SELECT 1 FROM thread_works matched_tw
                  WHERE matched_tw.thread_id = t.id AND matched_tw.is_primary = true
                )`
              : input.workId
                ? sql`EXISTS (
                    SELECT 1 FROM thread_works matched_tw
                    WHERE matched_tw.thread_id = t.id AND matched_tw.work_id = ${input.workId}::uuid
                  )`
                : excludeWorkId
                  ? sql`NOT EXISTS (
                      SELECT 1 FROM thread_works matched_tw
                      WHERE matched_tw.thread_id = t.id AND matched_tw.work_id = ${excludeWorkId}::uuid
                    )`
                  : sql`TRUE`;
      const cursorFilter =
        cursorActivity === null
          ? sql`TRUE`
          : pinnedFirst
            ? sql`(COALESCE(tus.is_favorite, false), t.last_activity_at, t.id) <
                (${cursorFavorite}::boolean, ${cursorActivity}::timestamptz, ${cursorThreadId}::uuid)`
            : sql`(t.last_activity_at, t.id) <
                (${cursorActivity}::timestamptz, ${cursorThreadId}::uuid)`;
      const orderBy = pinnedFirst
        ? sql`ORDER BY COALESCE(tus.is_favorite, false) DESC, t.last_activity_at DESC, t.id DESC`
        : sql`ORDER BY t.last_activity_at DESC, t.id DESC`;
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
          AND ${workFilter}
          AND (${searchPattern}::text IS NULL OR t.title ILIKE ${searchPattern} ESCAPE '\\')
          AND ${cursorFilter}
        ${orderBy}
        LIMIT ${input.limit}
      `;
      const rawRows = Array.from(
        (await currentDrizzleDb(db).execute(
          chatFeedRowsSql({ candidates, userId: input.userId, pinnedFirst }),
        )) as unknown as Iterable<ProjectChatSqlRow>,
      );
      const chatStates =
        rawRows.length > 0
          ? await chatStateReader.readMany(rawRows.map((row) => row.thread_id as ThreadId))
          : null;
      return rawRows.map((row) =>
        mapProjectChatRow(row, chatStates?.get(row.thread_id as ThreadId) ?? NEUTRAL_CHAT_STATE),
      );
    },
  };
}
