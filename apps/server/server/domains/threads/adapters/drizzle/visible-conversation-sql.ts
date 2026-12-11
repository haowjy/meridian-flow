import { GENERIC_SUBAGENT_NAME } from "@meridian/contracts/agents";
import type { ChatState, ProjectChatItem } from "@meridian/contracts/threads";
import { type SQL, type SQLWrapper, sql } from "drizzle-orm";

export type ProjectChatSqlRow = {
  thread_id: string;
  title: string;
  work_id: string | null;
  work_title: string | null;
  agent_name: string | null;
  last_message_preview: string | null;
  last_activity_at_exact: string;
  is_favorite: boolean;
  visibility: ProjectChatItem["visibility"];
  created_by_user_id: string;
};

const MAX_ACTIVE_LINEAGE_DEPTH = 10_000;

export function mapChatWork(
  workId: string | null,
  workTitle: string | null,
): { id: string; title: string } | null {
  return workId && workTitle ? { id: workId, title: workTitle } : null;
}

export function mapProjectChatRow(row: ProjectChatSqlRow, chatState: ChatState): ProjectChatItem {
  return {
    id: row.thread_id,
    title: row.title,
    work: mapChatWork(row.work_id, row.work_title),
    agentName: row.agent_name,
    lastMessagePreview: row.last_message_preview,
    lastActivityAt: row.last_activity_at_exact,
    chatState,
    isFavorite: row.is_favorite,
    visibility: row.visibility,
    userId: row.created_by_user_id,
  };
}

type ActionRequiredColumns = { activeLeafTurnId: SQLWrapper };

export function threadActionRequiredSql(columns: ActionRequiredColumns): SQL<boolean> {
  return sql<boolean>`COALESCE((
    WITH RECURSIVE active_lineage AS (
      SELECT tr.id, tr.parent_turn_id, tr.role, tr.status, 0 AS depth
      FROM turns tr WHERE tr.id = ${columns.activeLeafTurnId}
      UNION ALL
      SELECT parent.id, parent.parent_turn_id, parent.role, parent.status,
        active_lineage.depth + 1
      FROM active_lineage
      JOIN turns parent ON parent.id = active_lineage.parent_turn_id
      WHERE active_lineage.role <> 'assistant'
        AND active_lineage.depth < ${MAX_ACTIVE_LINEAGE_DEPTH}
    )
    SELECT nearest.status = 'awaiting_answer'
    FROM active_lineage nearest
    WHERE nearest.role = 'assistant'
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
    SELECT t.id AS thread_id, t.title, t.visibility, t.created_by_user_id,
      primary_work.work_id, primary_work.work_title, agent.agent_name,
      COALESCE(tus.is_favorite, false) AS is_favorite,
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
        WHEN tab.definition_revision_id IS NULL THEN ${GENERIC_SUBAGENT_NAME}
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
