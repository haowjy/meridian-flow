import type { ThreadId } from "@meridian/contracts/runtime";
import {
  type ChatWorkFilter,
  NEUTRAL_CHAT_STATE,
  type ProjectChatHelper,
  type ThreadVisibility,
} from "@meridian/contracts/threads";
import { type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import { chatVisibleSql, chatVisibleToSql } from "../../../../shared/space-visibility.js";
import type { ChatStateReader, ProjectChatFeedRepository } from "../../ports/repositories.js";
import { createDrizzleChatStateReader } from "./chat-state-reader.js";
import {
  chatFeedRowsSql,
  exactUtcTimestampSql,
  mapProjectChatRow,
  type ProjectChatSqlRow,
  visibleMcpChangeLogSql,
} from "./visible-conversation-sql.js";

type RunningHelperSqlRow = {
  id: string;
  parent_thread_id: string;
  title: string | null;
  visibility: ThreadVisibility;
  created_by_user_id: string;
  last_activity_at_exact: string;
};

function buildWorkFilterSql(filter: ChatWorkFilter): SQL {
  switch (filter.kind) {
    case "all":
      return sql`TRUE`;
    case "work":
      return filter.includeUnassigned
        ? sql`(EXISTS (
            SELECT 1 FROM thread_works matched_tw
            WHERE matched_tw.thread_id = t.id
              AND matched_tw.is_primary = true
              AND matched_tw.work_id = ${filter.workId}::uuid
          ) OR NOT EXISTS (
            SELECT 1 FROM thread_works matched_tw
            WHERE matched_tw.thread_id = t.id AND matched_tw.is_primary = true
          ))`
        : sql`EXISTS (
            SELECT 1 FROM thread_works matched_tw
            WHERE matched_tw.thread_id = t.id
              AND matched_tw.is_primary = true
              AND matched_tw.work_id = ${filter.workId}::uuid
          )`;
    case "excludeWork":
      return filter.excludeUnassigned
        ? sql`EXISTS (
            SELECT 1 FROM thread_works matched_tw
            WHERE matched_tw.thread_id = t.id
              AND matched_tw.is_primary = true
              AND matched_tw.work_id <> ${filter.workId}::uuid
          )`
        : sql`NOT EXISTS (
            SELECT 1 FROM thread_works matched_tw
            WHERE matched_tw.thread_id = t.id
              AND matched_tw.is_primary = true
              AND matched_tw.work_id = ${filter.workId}::uuid
          )`;
  }
}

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
      const workFilter = buildWorkFilterSql(input.workFilter);
      const searchPattern = input.search
        ? `%${input.search.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
        : null;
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
          AND ${chatVisibleSql(
            { role: sql`sm.role`, userId: input.userId },
            {
              visibility: sql`t.visibility`,
              createdByUserId: sql`t.created_by_user_id`,
              draftId: sql`t.draft_id`,
            },
          )}
          AND t.kind = 'primary'
          AND t.deleted_at IS NULL
          AND ${visibleMcpChangeLogSql()}
          AND ${workFilter}
          AND (${searchPattern}::text IS NULL OR t.title ILIKE ${searchPattern} ESCAPE '\\')
          AND ${cursorFilter}
        ${orderBy}
        LIMIT ${input.limit}
      `;
      const conn = currentDrizzleDb(db);
      const rawRows = Array.from(
        (await conn.execute(
          chatFeedRowsSql({ candidates, userId: input.userId, pinnedFirst }),
        )) as unknown as Iterable<ProjectChatSqlRow>,
      );
      if (rawRows.length === 0) return [];
      const primaryIds = rawRows.map((row) => row.thread_id as ThreadId);
      const helperRows = Array.from(
        (await conn.execute(sql`
          SELECT t.id, t.parent_thread_id, t.title, t.visibility, t.created_by_user_id,
            ${exactUtcTimestampSql(sql`t.last_activity_at`)} AS last_activity_at_exact
          FROM threads t
          WHERE t.parent_thread_id IN (${sql.join(
            primaryIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
            AND t.kind = 'subagent'
            AND t.spawn_status = 'running'
            AND t.deleted_at IS NULL
            AND ${chatVisibleToSql(sql`t.project_id`, input.userId, {
              visibility: sql`t.visibility`,
              createdByUserId: sql`t.created_by_user_id`,
              draftId: sql`t.draft_id`,
            })}
          ORDER BY t.created_at ASC, t.id ASC
        `)) as unknown as Iterable<RunningHelperSqlRow>,
      );
      const allIds =
        helperRows.length > 0
          ? [...primaryIds, ...helperRows.map((row) => row.id as ThreadId)]
          : primaryIds;
      const chatStates = await chatStateReader.readMany(allIds);
      const helpersByParent = new Map<string, ProjectChatHelper[]>();
      for (const helper of helperRows) {
        const list = helpersByParent.get(helper.parent_thread_id) ?? [];
        list.push({
          id: helper.id,
          title: helper.title ?? "",
          lastActivityAt: helper.last_activity_at_exact,
          chatState: chatStates.get(helper.id as ThreadId) ?? NEUTRAL_CHAT_STATE,
          visibility: helper.visibility,
          userId: helper.created_by_user_id,
        });
        helpersByParent.set(helper.parent_thread_id, list);
      }
      return rawRows.map((row) => {
        const item = mapProjectChatRow(
          row,
          chatStates.get(row.thread_id as ThreadId) ?? NEUTRAL_CHAT_STATE,
        );
        const runningHelpers = helpersByParent.get(row.thread_id);
        return runningHelpers ? { ...item, runningHelpers } : item;
      });
    },
  };
}
