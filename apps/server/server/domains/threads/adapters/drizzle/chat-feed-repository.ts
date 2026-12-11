import type { ThreadId, WorkId } from "@meridian/contracts/runtime";
import {
  NEUTRAL_CHAT_STATE,
  type ProjectChatHelper,
  type ThreadVisibility,
} from "@meridian/contracts/threads";
import { type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import type { ChatStateReader, ProjectChatFeedRepository } from "../../ports/repositories.js";
import { createDrizzleChatStateReader } from "./chat-state-reader.js";
import {
  chatFeedRowsSql,
  exactUtcTimestampSql,
  mapProjectChatRow,
  type ProjectChatSqlRow,
  threadActionRequiredSql,
} from "./visible-conversation-sql.js";

type RunningHelperSqlRow = {
  id: string;
  parent_thread_id: string;
  title: string | null;
  visibility: ThreadVisibility;
  created_by_user_id: string;
  last_activity_at_exact: string;
};

type FeedSummarySqlRow = {
  needs_you_count: number;
  working_count: number;
};

function buildFeedFilterSql(input: {
  workId: WorkId | null;
  excludeWorkId?: WorkId | null;
  noWork?: boolean;
  search: string | null;
}): { workFilter: SQL; searchPattern: string | null } {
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
  return { workFilter, searchPattern };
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
      const { workFilter, searchPattern } = buildFeedFilterSql(input);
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
            AND (t.visibility = 'space' OR t.created_by_user_id = ${input.userId}::uuid)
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
    async querySummary(input) {
      const { workFilter, searchPattern } = buildFeedFilterSql(input);
      const rows = Array.from(
        (await currentDrizzleDb(db).execute(sql`
          WITH matching AS (
            SELECT t.id, t.inbox_blocked_reason, t.active_leaf_turn_id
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
          ),
          states AS (
            SELECT
              EXISTS (SELECT 1 FROM thread_run_leases l WHERE l.thread_id = m.id)
                OR EXISTS (
                  SELECT 1 FROM turns tr
                  WHERE tr.thread_id = m.id
                    AND tr.role = 'system'
                    AND tr.status = 'pending'
                    AND tr.metadata->>'kind' = 'derivation_seed'
                    AND tr.metadata->>'derivation' = 'handoff'
                ) AS has_lease,
              m.inbox_blocked_reason = 'credits_exhausted'
                OR ${threadActionRequiredSql({ activeLeafTurnId: sql`m.active_leaf_turn_id` })} AS is_needs_you_base,
              EXISTS (
                SELECT 1 FROM thread_inbox_messages im
                WHERE im.thread_id = m.id
                  AND im.delivered_at IS NULL
                  AND COALESCE(im.body->>'kind', '') <> 'work_context_refresh'
              )
                OR EXISTS (
                  SELECT 1 FROM threads child
                  WHERE child.parent_thread_id = m.id
                    AND child.kind = 'subagent'
                    AND child.spawn_status = 'running'
                    AND child.deleted_at IS NULL
                ) AS has_queued_or_subagent
            FROM matching m
          )
          SELECT
            COUNT(*) FILTER (WHERE NOT has_lease AND is_needs_you_base)::int AS needs_you_count,
            COUNT(*) FILTER (WHERE has_lease OR (NOT is_needs_you_base AND has_queued_or_subagent))::int AS working_count
          FROM states
        `)) as unknown as Iterable<FeedSummarySqlRow>,
      );
      const row = rows[0];
      return {
        needsYouCount: Number(row?.needs_you_count ?? 0),
        workingCount: Number(row?.working_count ?? 0),
      };
    },
  };
}
