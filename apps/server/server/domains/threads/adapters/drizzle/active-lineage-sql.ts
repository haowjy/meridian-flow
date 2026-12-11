import type { TurnId } from "@meridian/contracts/runtime";
import { SYSTEM_TURN_KINDS } from "@meridian/contracts/threads";
import { type SQL, sql } from "drizzle-orm";
import { notHandedBackSql } from "./handed-back.js";

export const MAX_ACTIVE_LINEAGE_DEPTH = 10_000;

/** SQL equivalent of `@meridian/contracts/threads`'s `isClosingRow`. */
export function isClosingRowSql(alias: string): SQL {
  const a = sql.raw(alias);
  return sql`(
    ${a}.role = 'compaction'
    OR (
      COALESCE(${a}.metadata->>'kind', '') NOT IN (${sql.join(
        SYSTEM_TURN_KINDS.map((kind) => sql`${kind}`),
        sql`, `,
      )})
      AND (
        (${a}.role = 'user' AND (${a}.origin = 'writer' OR (${a}.origin = 'system' AND COALESCE(${a}.metadata->>'kind', '') = 'inbox_message')))
        OR (${a}.role = 'assistant' AND ${a}.origin = 'assistant')
      )
    )
  )`;
}

/**
 * Per-path forgetting predicate evaluated against a CTE of non-handed-back active-lineage turns.
 * Matches `forgottenIdsOnPath` in `active-lineage.ts` and `recompute_thread_chat_activity` in `baseline.sql`.
 */
export function isForgottenOnLineageSql(turnAlias: string, liveLineageCteName: string): SQL {
  const l = sql.raw(turnAlias);
  const cte = sql.raw(liveLineageCteName);
  return sql`(
    ${l}.forgotten_by_turn_id IS NOT NULL
    AND (
      ${l}.forgotten_by_turn_id = ${l}.id
      OR EXISTS (SELECT 1 FROM ${cte} x WHERE x.id = ${l}.forgotten_by_turn_id)
      OR EXISTS (
        SELECT 1 FROM ${cte} x
        WHERE x.thread_id = ${l}.thread_id
          AND x.position > ${l}.position
          AND ${isClosingRowSql("x")}
      )
    )
  )`;
}

/**
 * Recursive CTE body walking `parent_turn_id` from one or more leaf turn IDs.
 * Because `parent_turn_id` stays within a single thread, seeding with each fork segment's
 * leaf (`origin_turn_id` for ancestors, `active_leaf_turn_id` locally) walks the entire
 * active lineage in one PK-indexed recursive scan.
 */
export function activeLineageCteBodySql(seedWhereSql: SQL, cteName = "active_lineage"): SQL {
  const cte = sql.raw(cteName);
  return sql`${cte} AS (
    SELECT tr.id, tr.thread_id, tr.parent_turn_id, tr.position, tr.role, tr.origin,
      tr.status, tr.prompt_bake_id, tr.metadata, tr.forgotten_by_turn_id, 0 AS depth
    FROM turns tr
    WHERE ${seedWhereSql}
    UNION ALL
    SELECT parent.id, parent.thread_id, parent.parent_turn_id, parent.position, parent.role,
      parent.origin, parent.status, parent.prompt_bake_id, parent.metadata,
      parent.forgotten_by_turn_id, ${cte}.depth + 1
    FROM ${cte}
    JOIN turns parent ON parent.id = ${cte}.parent_turn_id AND parent.thread_id = ${cte}.thread_id
    WHERE ${cte}.depth < ${MAX_ACTIVE_LINEAGE_DEPTH}
  )`;
}

export function activeLineageSeedsSql(leafTurnIds: readonly TurnId[]): SQL {
  if (leafTurnIds.length === 0) return sql`FALSE`;
  if (leafTurnIds.length === 1) return sql`tr.id = ${leafTurnIds[0]}::uuid`;
  return sql`tr.id IN (${sql.join(
    leafTurnIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  )})`;
}

export function liveLineageCteBodySql(
  sourceCteName = "active_lineage",
  cteName = "live_lineage",
  extraWhereSql?: SQL,
): SQL {
  const src = sql.raw(sourceCteName);
  const cte = sql.raw(cteName);
  return sql`${cte} AS (
    SELECT l.*
    FROM ${src} l
    WHERE ${notHandedBackSql("l.id")}
      ${extraWhereSql ? sql`AND ${extraWhereSql}` : sql``}
  )`;
}

export function isTurnOnLocalActiveLineageSql(
  activeLeafTurnIdSql: SQL,
  targetTurnIdSql: SQL,
): SQL<boolean> {
  return sql<boolean>`EXISTS (
    WITH RECURSIVE lineage AS (
      SELECT tr.id, tr.parent_turn_id, 0 AS depth
      FROM turns tr
      WHERE tr.id = ${activeLeafTurnIdSql}
      UNION ALL
      SELECT parent.id, parent.parent_turn_id, lineage.depth + 1
      FROM lineage
      JOIN turns parent ON parent.id = lineage.parent_turn_id
      WHERE lineage.id <> ${targetTurnIdSql}
        AND lineage.depth < ${MAX_ACTIVE_LINEAGE_DEPTH}
    )
    SELECT 1 FROM lineage WHERE id = ${targetTurnIdSql}
  )`;
}
