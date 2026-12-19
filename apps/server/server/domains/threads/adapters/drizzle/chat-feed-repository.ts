import type { ThreadId } from "@meridian/contracts/runtime";
import {
  type ChatWorkFilter,
  NEUTRAL_CHAT_STATE,
  type ProjectChatHelper,
  type ProjectChatMatch,
  SYSTEM_TURN_KINDS,
  type ThreadVisibility,
} from "@meridian/contracts/threads";
import { searchLikePatternSql } from "@meridian/database/schema";
import { markdownParser, markdownPlainText } from "@meridian/markup";
import { type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDatabase } from "../../../../shared/drizzle-transaction.js";
import { chatVisibleToSql } from "../../../../shared/space-visibility.js";
import { type SearchSnippet, searchSnippet, searchTextMatches } from "../../domain/search-text.js";
import type { ChatStateReader, ProjectChatFeedRepository } from "../../ports/repositories.js";
import { createDrizzleChatStateReader } from "./chat-state-reader.js";
import { notHandedBackSql } from "./handed-back.js";
import {
  chatFeedRowsSql,
  exactUtcTimestampSql,
  mapProjectChatRow,
  type ProjectChatSqlRow,
  readableChatSql,
  visibleConnectedAppChatSql,
} from "./visible-conversation-sql.js";

type RunningHelperSqlRow = {
  id: string;
  parent_thread_id: string;
  title: string | null;
  visibility: ThreadVisibility;
  created_by_user_id: string;
  last_activity_at_exact: string;
};

const markdown = markdownParser().freeze();

type MatchedBlockSqlRow = { thread_id: string; turn_id: string; model_text: string };

/** A message the writer sees as one: their own or the AI's reply, not forgotten or handed back. */
function writerVisibleMessageSql(alias: string): SQL {
  const a = sql.raw(alias);
  return sql`((${a}.role = 'user' AND ${a}.origin = 'writer')
      OR (${a}.role = 'assistant' AND ${a}.origin = 'assistant'))
    AND COALESCE(${a}.metadata->>'kind', '') NOT IN (${sql.join(
      SYSTEM_TURN_KINDS.map((kind) => sql`${kind}`),
      sql`, `,
    )})
    AND ${a}.forgotten_by_turn_id IS NULL
    AND ${notHandedBackSql(`${alias}.id`)}`;
}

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
      const search = input.search;
      // OFFSET 0 keeps the message check per chat: without it Postgres may hash every
      // matching message in the database before returning the newest page.
      const searchFilter = search
        ? sql`(t.search_title LIKE ${searchLikePatternSql(search)} OR EXISTS (
            SELECT 1 FROM turns tr
            JOIN turn_blocks b ON b.turn_id = tr.id
            WHERE tr.thread_id = t.id
              AND b.search_text LIKE ${searchLikePatternSql(search)}
              AND ${writerVisibleMessageSql("tr")}
            OFFSET 0
          ))`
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
        LEFT JOIN thread_user_state tus
          ON tus.thread_id = t.id AND tus.user_id = ${input.userId}::uuid
        WHERE ${readableChatSql({ thread: "t", projectId: input.projectId, userId: input.userId })}
          AND t.kind = 'primary'
          AND ${visibleConnectedAppChatSql()}
          AND ${workFilter}
          AND ${searchFilter}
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
            })}
          ORDER BY t.created_at ASC, t.id ASC
        `)) as unknown as Iterable<RunningHelperSqlRow>,
      );
      const messageMatches = search
        ? await readMessageMatches(conn, primaryIds, search)
        : new Map<string, ProjectChatMatch>();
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
        const match = messageMatches.get(row.thread_id);
        return {
          ...item,
          ...(runningHelpers ? { runningHelpers } : {}),
          ...(match ? { match } : {}),
        };
      });
    },
  };
}

async function readMessageMatches(
  conn: ReturnType<typeof currentDrizzleDb>,
  threadIds: readonly string[],
  search: string,
): Promise<Map<string, ProjectChatMatch>> {
  if (threadIds.length === 0) return new Map();
  const rows = Array.from(
    (await conn.execute(sql`
      SELECT m.thread_id, newest.turn_id, newest.model_text
      FROM unnest(ARRAY[${sql.join(
        threadIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )}]) AS m(thread_id)
      -- A chat found by its title needs no message to explain it.
      JOIN threads t ON t.id = m.thread_id AND t.search_title NOT LIKE ${searchLikePatternSql(search)}
      CROSS JOIN LATERAL (
        SELECT b.turn_id, b.model_text
        FROM turns tr
        JOIN turn_blocks b ON b.turn_id = tr.id
        WHERE tr.thread_id = m.thread_id
          AND b.search_text LIKE ${searchLikePatternSql(search)}
          AND ${writerVisibleMessageSql("tr")}
        ORDER BY tr.position DESC, b.sequence ASC
        LIMIT 1
      ) newest
    `)) as unknown as Iterable<MatchedBlockSqlRow>,
  );
  const matches = new Map<string, ProjectChatMatch>();
  for (const row of rows) {
    const cut = messageSnippet(row.model_text, search);
    if (cut) matches.set(row.thread_id, { turnId: row.turn_id, ...cut });
  }
  return matches;
}

/**
 * Writers read replies rendered, so the snippet is the message's words without markdown. Only
 * the passages holding the query are parsed: a reply can run to chapter length, and parsing
 * costs about 2 ms per KB on the request thread for each of a page's chats. A passage cut from
 * inside a code fence reads as prose, which a snippet tolerates. A query that only matched
 * markup (a link's address) leaves the chat with no snippet.
 */
function messageSnippet(text: string, search: string): SearchSnippet | null {
  let found = false;
  for (const passage of text.split(/\n\s*\n/u)) {
    if (!searchTextMatches(passage, search)) continue;
    found = true;
    const cut = searchSnippet(markdownPlainText(markdown.parse(passage)), search);
    if (cut) return cut;
  }
  // The query spans a paragraph break.
  return found ? null : searchSnippet(markdownPlainText(markdown.parse(text)), search);
}
