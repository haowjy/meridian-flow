import { GENERIC_SUBAGENT_NAME } from "@meridian/contracts/agents";
import type { ChatState, ProjectChatItem } from "@meridian/contracts/threads";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";
import { chatVisibleSql, spaceMemberSql } from "../../../../shared/space-visibility.js";
import { activeLineageCteBodySql } from "./active-lineage-sql.js";

export type ProjectChatSqlRow = {
  thread_id: string;
  ref: string | null;
  title: string;
  work_id: string | null;
  work_title: string | null;
  agent_name: string | null;
  last_message_preview: string | null;
  last_activity_at_exact: string;
  is_favorite: boolean;
  connected_app_label: string | null;
  visibility: ProjectChatItem["visibility"];
  created_by_user_id: string;
};

/**
 * The chats `userId` may read in `projectId`, by the chat feed's rule: live chats in a live
 * Space they are a member of now, their own or shared with the Space. Helpers included.
 */
export function readableChatSql(input: {
  thread: string;
  projectId: string | SQL;
  userId: string;
}): SQL {
  const t = sql.identifier(input.thread);
  return sql`${t}.project_id = ${input.projectId}::uuid
    -- Checked once, apart from the chats, so a feed page stays one newest-first index walk.
    AND EXISTS (
      SELECT 1 FROM projects p
      WHERE p.id = ${input.projectId}::uuid
        AND p.deleted_at IS NULL
        AND ${spaceMemberSql(sql`p.id`, input.userId)}
    )
    AND ${chatVisibleSql(
      { role: sql`1`, userId: input.userId },
      { visibility: sql`${t}.visibility`, createdByUserId: sql`${t}.created_by_user_id` },
    )}
    AND ${t}.deleted_at IS NULL`;
}

export function mapChatWork(
  workId: string | null,
  workTitle: string | null,
): { id: string; title: string } | null {
  return workId && workTitle ? { id: workId, title: workTitle } : null;
}
export function mapProjectChatRow(row: ProjectChatSqlRow, chatState: ChatState): ProjectChatItem {
  return {
    id: row.thread_id,
    ...(row.ref ? { ref: row.ref } : {}),
    title: row.title,
    work: mapChatWork(row.work_id, row.work_title),
    agentName: row.agent_name,
    lastMessagePreview: row.last_message_preview,
    lastActivityAt: row.last_activity_at_exact,
    chatState,
    isFavorite: row.is_favorite,
    ...(row.connected_app_label ? { connectedAppLabel: row.connected_app_label } : {}),
    visibility: row.visibility,
    userId: row.created_by_user_id,
  };
}

type ActionRequiredColumns = { activeLeafTurnId: SQLWrapper };

export function threadActionRequiredSql(columns: ActionRequiredColumns): SQL<boolean> {
  return sql<boolean>`COALESCE((
    WITH RECURSIVE ${activeLineageCteBodySql(
      sql`tr.id = ${columns.activeLeafTurnId}`,
      "active_lineage",
      sql`active_lineage.role <> 'assistant'`,
    )}
    SELECT nearest.status = 'awaiting_answer'
    FROM active_lineage nearest
    WHERE nearest.role = 'assistant'
    ORDER BY nearest.depth ASC
    LIMIT 1
  ), false)`;
}

export function projectChatPreviewLateral(headTurnId: SQL): SQL {
  return sql`LATERAL (
    SELECT NULLIF(left(btrim(regexp_replace(COALESCE(
      string_agg(NULLIF(block.model_text, ''), ' ' ORDER BY block.sequence), ''),
      '[[:space:]]+', ' ', 'g')), 240), '') AS last_message_preview
    FROM turn_blocks block
    WHERE block.turn_id = ${headTurnId}
      AND block.block_type = 'text'
  ) AS conversation_preview`;
}

/** SQL twin of `isConnectedAppChat`. */
export function connectedAppChatSql(metadata: SQLWrapper): SQL<boolean> {
  return sql<boolean>`COALESCE(${metadata} ? 'mcpChangeLog', false)`;
}

export function visibleConnectedAppChatSql(
  columns: { activeLeafTurnId: SQLWrapper; metadata: SQLWrapper } | SQL = sql`t`,
): SQL {
  if ("activeLeafTurnId" in columns) {
    return sql`(${columns.activeLeafTurnId} IS NOT NULL OR NOT ${connectedAppChatSql(columns.metadata)})`;
  }
  return sql`(${columns}.active_leaf_turn_id IS NOT NULL OR NOT ${connectedAppChatSql(sql`${columns}.metadata`)})`;
}

export function exactUtcTimestampSql(value: SQL): SQL<string> {
  return sql<string>`to_char(${value} AT TIME ZONE 'UTC',
    'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
}

export function chatFeedRowsSql(input: {
  candidates: SQL;
  userId: string;
  pinnedFirst?: boolean;
}): SQL {
  const orderBy = input.pinnedFirst
    ? sql`ORDER BY COALESCE(tus.is_favorite, false) DESC, t.last_activity_at DESC, t.id DESC`
    : sql`ORDER BY t.last_activity_at DESC, t.id DESC`;
  return sql`
    WITH candidates AS (${input.candidates})
    SELECT t.id AS thread_id, t.ref, t.title, t.visibility, t.created_by_user_id,
      primary_work.work_id, primary_work.work_title, agent.agent_name,
      COALESCE(tus.is_favorite, false) AS is_favorite,
      CASE WHEN ${connectedAppChatSql(sql`t.metadata`)}
        THEN COALESCE(NULLIF(btrim(t.metadata->'mcpChangeLog'->>'clientLabel'), ''), 'Connected app')
        ELSE NULL
      END AS connected_app_label,
      conversation_preview.last_message_preview,
      ${exactUtcTimestampSql(sql`t.last_activity_at`)} AS last_activity_at_exact
    FROM candidates
    JOIN threads t ON t.id = candidates.thread_id
    LEFT JOIN LATERAL (
      SELECT tw.work_id, w.name AS work_title
      FROM thread_works tw LEFT JOIN works w ON w.id = tw.work_id AND w.deleted_at IS NULL
      WHERE tw.thread_id = t.id AND tw.is_primary = true
    ) primary_work ON true
    LEFT JOIN LATERAL (
      SELECT CASE WHEN tab.thread_id IS NULL THEN NULL
        WHEN tab.definition_revision_id IS NULL THEN CASE WHEN t.kind = 'subagent' THEN ${GENERIC_SUBAGENT_NAME} END
        ELSE COALESCE(adr.definition->'metadata'->>'name', adr.slug) END AS agent_name
      FROM thread_agent_bindings tab
      LEFT JOIN agent_definition_revisions adr ON adr.id = tab.definition_revision_id
      WHERE tab.thread_id = t.id
    ) agent ON true
    LEFT JOIN thread_user_state tus ON tus.thread_id = t.id AND tus.user_id = ${input.userId}::uuid
    LEFT JOIN turns head ON head.id = t.conversational_leaf_turn_id
    LEFT JOIN ${projectChatPreviewLateral(sql`t.conversational_leaf_turn_id`)} ON true
    ${orderBy}
  `;
}
