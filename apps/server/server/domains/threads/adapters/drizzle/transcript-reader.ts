import type { TurnId } from "@meridian/contracts/runtime";
import type { Block, Turn } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type {
  FindMatchingTurnIdsInput,
  HydratedTurn,
  LineageTurnHeader,
  ReadTranscriptItemsInput,
  TranscriptItemRow,
  TranscriptSpan,
  TurnRepository,
} from "../../ports/repositories.js";
import {
  activeLineageCteBodySql,
  activeLineageSeedsSql,
  isForgottenOnLineageSql,
  liveLineageCteBodySql,
} from "./active-lineage-sql.js";
import { mapBlock, mapTurn } from "./mappers.js";

type ItemKey = { turn_id: string; position: number; sequence: number; block_id: string | null };

function spansLeafIds(spans: readonly TranscriptSpan[]): TurnId[] {
  return spans.flatMap((span) => (span.leafTurnId ? [span.leafTurnId] : []));
}

function spanBoundsSql(spans: readonly TranscriptSpan[], alias = "l"): SQL {
  const a = sql.raw(alias);
  const active = spans.filter((span) => span.leafTurnId !== null);
  if (active.length === 0) return sql`FALSE`;
  const clauses = active.map(
    (span) => sql`(
      ${a}.thread_id = ${span.threadId}::uuid
      AND ${a}.position > ${span.afterPosition}
      ${span.throughPosition === null ? sql`` : sql`AND ${a}.position <= ${span.throughPosition}`}
    )`,
  );
  return sql`(${sql.join(clauses, sql` OR `)})`;
}

function transcriptLineageWithSql(spans: readonly TranscriptSpan[]): SQL {
  const leafIds = spansLeafIds(spans);
  return sql`WITH RECURSIVE
    ${activeLineageCteBodySql(activeLineageSeedsSql(leafIds))},
    ${liveLineageCteBodySql("active_lineage", "live_lineage", spanBoundsSql(spans, "l"))}`;
}

export function transcriptItemKeysSql(input: ReadTranscriptItemsInput) {
  const direction = input.order === "newest_first" ? sql`DESC` : sql`ASC`;
  const leafIds = spansLeafIds(input.spans);
  if (leafIds.length === 0) {
    return sql`SELECT NULL::uuid AS turn_id, 0::int AS position, -1::int AS sequence, NULL::uuid AS block_id WHERE FALSE`;
  }

  const positionConditions: SQL[] = [sql`NOT ${isForgottenOnLineageSql("t", "live_lineage")}`];
  if (input.through) positionConditions.push(sql`t.position <= ${input.through.position}`);
  if (input.after) {
    const compare =
      input.order === "newest_first"
        ? input.unit === "item"
          ? sql`<=`
          : sql`<`
        : input.unit === "item"
          ? sql`>=`
          : sql`>`;
    positionConditions.push(sql`t.position ${compare} ${input.after.position}`);
  }

  if (input.unit === "turn") {
    return sql`
      ${transcriptLineageWithSql(input.spans)}
      SELECT t.id AS turn_id, t.position, -1::int AS sequence, NULL::uuid AS block_id
      FROM live_lineage t
      WHERE ${sql.join(positionConditions, sql` AND `)}
      ORDER BY t.position ${direction}
      LIMIT ${input.limit + 1}
    `;
  }

  const throughBlockBound = input.through
    ? sql`AND b.sequence <= CASE WHEN t.position = ${input.through.position} THEN ${input.through.sequence} ELSE 2147483647 END`
    : sql``;
  const afterBlockBound = input.after
    ? sql`AND b.sequence ${input.order === "newest_first" ? sql`<` : sql`>`}
        CASE WHEN t.position = ${input.after.position} THEN ${input.after.sequence}
          ELSE ${input.order === "newest_first" ? sql`2147483647` : sql`-1`} END`
    : sql``;

  return sql`
    ${transcriptLineageWithSql(input.spans)}
    SELECT t.id AS turn_id, t.position, b.sequence, b.id AS block_id
    FROM (
      SELECT t.id, t.thread_id, t.position
      FROM live_lineage t
      WHERE ${sql.join(positionConditions, sql` AND `)}
      ORDER BY t.position ${direction}
      LIMIT ${input.limit + 2}
    ) t
    CROSS JOIN LATERAL (
      SELECT selected.id, selected.sequence
      FROM (
        SELECT b.id, b.sequence
        FROM turn_blocks b
        WHERE b.turn_id = t.id
          ${throughBlockBound}
          ${afterBlockBound}
        ORDER BY b.sequence ${direction}
        LIMIT ${input.limit + 1}
      ) selected
      UNION ALL
      SELECT NULL::uuid AS id, -1::int AS sequence
      WHERE NOT EXISTS (
        SELECT 1 FROM turn_blocks existing WHERE existing.turn_id = t.id
      )
    ) b
    WHERE ${input.through ? sql`(t.position < ${input.through.position} OR (t.position = ${input.through.position} AND b.sequence <= ${input.through.sequence}))` : sql`TRUE`}
      AND ${input.after ? sql`(t.position ${input.order === "newest_first" ? sql`<` : sql`>`} ${input.after.position} OR (t.position = ${input.after.position} AND b.sequence ${input.order === "newest_first" ? sql`<` : sql`>`} ${input.after.sequence}))` : sql`TRUE`}
    ORDER BY t.position ${direction}, b.sequence ${direction}
    LIMIT ${input.limit + 1}
  `;
}

async function loadTurnsAndBlocks(
  db: ReturnType<typeof currentDrizzleDb>,
  turnIds: readonly string[],
): Promise<{ turnById: Map<string, Turn>; blocksByTurn: Map<string, Block[]> }> {
  const uniqueIds = [...new Set(turnIds)];
  if (uniqueIds.length === 0) return { turnById: new Map(), blocksByTurn: new Map() };
  const [turnRows, blockRows] = await Promise.all([
    db.select().from(schema.turns).where(inArray(schema.turns.id, uniqueIds)),
    db
      .select(schema.turnBlockReadColumns)
      .from(schema.turnBlocks)
      .where(inArray(schema.turnBlocks.turnId, uniqueIds))
      .orderBy(asc(schema.turnBlocks.sequence)),
  ]);
  const turnById = new Map(turnRows.map((row) => [row.id, mapTurn(row)]));
  const blocksByTurn = new Map<string, Block[]>();
  for (const row of blockRows) {
    const block = mapBlock(row);
    const list = blocksByTurn.get(block.turnId) ?? [];
    list.push(block);
    blocksByTurn.set(block.turnId, list);
  }
  return { turnById, blocksByTurn };
}

export function transcriptUnsettledTurnsSql(spans: readonly TranscriptSpan[]) {
  const leafIds = spansLeafIds(spans);
  if (leafIds.length === 0) {
    return sql`SELECT NULL::uuid AS id WHERE FALSE`;
  }
  return sql`
    WITH RECURSIVE ${activeLineageCteBodySql(activeLineageSeedsSql(leafIds))}
    SELECT l.id
    FROM active_lineage l
    WHERE ${spanBoundsSql(spans, "l")}
      AND l.status IN ('pending','streaming','awaiting_answer')
    ORDER BY l.position ASC
    LIMIT 1
  `;
}

export function transcriptBoundariesSql(spans: readonly TranscriptSpan[]) {
  const leafIds = spansLeafIds(spans);
  if (leafIds.length === 0) {
    return sql`SELECT NULL::uuid AS id WHERE FALSE`;
  }
  return sql`
    WITH RECURSIVE ${activeLineageCteBodySql(activeLineageSeedsSql(leafIds))}
    SELECT l.id
    FROM active_lineage l
    WHERE ${spanBoundsSql(spans, "l")}
      AND l.prompt_bake_id IS NOT NULL
      AND l.status = 'complete'
    ORDER BY l.position ASC
  `;
}

export function createDrizzleTranscriptReader(
  db: DrizzleDb,
): Pick<
  TurnRepository,
  | "readTranscriptItems"
  | "listVisibleLineageTurns"
  | "findMatchingTurnIds"
  | "loadTurnsWithBlocks"
  | "findFirstUnsettledTranscriptTurn"
  | "hasTranscriptPosition"
  | "listUnsettledForThread"
  | "listTranscriptBoundaries"
  | "listUnsettledPrimaryTurns"
> {
  const turns = () => currentDrizzleDb(db);
  return {
    async readTranscriptItems(input): Promise<TranscriptItemRow[]> {
      if (spansLeafIds(input.spans).length === 0 || input.limit <= 0) return [];
      const keyResult = await turns().execute(transcriptItemKeysSql(input));
      const keys = Array.from(keyResult as unknown as Iterable<ItemKey>);
      if (keys.length === 0) return [];
      const turnIds = [...new Set(keys.map((key) => key.turn_id))];
      const blockIds = [...new Set(keys.flatMap((key) => (key.block_id ? [key.block_id] : [])))];
      const turnRows = await turns()
        .select()
        .from(schema.turns)
        .where(inArray(schema.turns.id, turnIds));
      const blockRows =
        input.unit === "turn"
          ? await turns()
              .select(schema.turnBlockReadColumns)
              .from(schema.turnBlocks)
              .where(inArray(schema.turnBlocks.turnId, turnIds))
          : blockIds.length === 0
            ? []
            : await turns()
                .select(schema.turnBlockReadColumns)
                .from(schema.turnBlocks)
                .where(inArray(schema.turnBlocks.id, blockIds));
      const turnById = new Map(turnRows.map((row) => [row.id, mapTurn(row)]));
      const blockById = new Map(blockRows.map((row) => [row.id, mapBlock(row)]));
      const blockByTurn = new Map<string, ReturnType<typeof mapBlock>[]>();
      for (const row of blockRows) {
        const block = mapBlock(row);
        const owned = blockByTurn.get(block.turnId) ?? [];
        owned.push(block);
        blockByTurn.set(block.turnId, owned);
      }
      return keys.flatMap((key) => {
        const turn = turnById.get(key.turn_id);
        if (!turn) return [];
        if (input.unit === "turn") {
          const owned = (blockByTurn.get(key.turn_id) ?? []).sort(
            (left, right) => left.sequence - right.sequence,
          );
          return owned.length > 0
            ? owned.map((block) => ({ turn, block, sequence: block.sequence }))
            : [{ turn, block: null, sequence: -1 }];
        }
        return [
          {
            turn,
            block: key.block_id ? (blockById.get(key.block_id) ?? null) : null,
            sequence: key.sequence,
          },
        ];
      });
    },
    async listVisibleLineageTurns(spans): Promise<LineageTurnHeader[]> {
      if (spansLeafIds(spans).length === 0) return [];
      const result = await turns().execute(sql`
        ${transcriptLineageWithSql(spans)}
        SELECT t.id, t.thread_id, t.position, t.role, t.origin, t.status, t.metadata
        FROM live_lineage t
        WHERE NOT ${isForgottenOnLineageSql("t", "live_lineage")}
        ORDER BY t.position ASC
      `);
      return Array.from(
        result as unknown as Iterable<{
          id: string;
          thread_id: string;
          position: number;
          role: Turn["role"];
          origin: Turn["origin"];
          status: Turn["status"];
          metadata: Turn["metadata"];
        }>,
      ).map((row) => ({
        id: row.id as TurnId,
        threadId: row.thread_id as Turn["threadId"],
        position: row.position,
        role: row.role,
        origin: row.origin,
        status: row.status,
        metadata: row.metadata ?? null,
      }));
    },
    async findMatchingTurnIds(input: FindMatchingTurnIdsInput): Promise<TurnId[]> {
      const uniqueTurnIds = [...new Set(input.turnIds)];
      if (uniqueTurnIds.length === 0 || input.blockTypes.length === 0) return [];
      const conditions: SQL[] = [
        inArray(schema.turnBlocks.turnId, uniqueTurnIds),
        inArray(schema.turnBlocks.blockType, [...input.blockTypes] as Block["blockType"][]),
      ];
      if (input.toolNames && input.toolNames.length > 0) {
        const names = sql.join(
          input.toolNames.map((name) => sql`${name}`),
          sql`, `,
        );
        conditions.push(
          sql`(${schema.turnBlocks.content}->>'toolName' IN (${names}) OR ${schema.turnBlocks.content}->>'deferredTool' IN (${names}))`,
        );
      }
      if (input.query !== undefined) {
        // Text blocks match exactly as chat search does. Other blocks only prefilter the
        // rendered-entry matcher, so their JSON may over-match.
        conditions.push(
          sql`CASE WHEN ${schema.turnBlocks.blockType} = 'text'
            THEN ${schema.turnBlocks.searchText} LIKE ${schema.searchLikePatternSql(input.query)}
            ELSE strpos(
              ${schema.searchNormalizedSql(sql`COALESCE(${schema.turnBlocks.modelText}, '') || ' ' || COALESCE(${schema.turnBlocks.content}::text, '')`)},
              ${schema.searchNormalizedSql(sql`${input.query}::text`)}
            ) > 0 END`,
        );
      }
      const rows = await turns()
        .selectDistinct({ turnId: schema.turnBlocks.turnId })
        .from(schema.turnBlocks)
        .where(and(...conditions));
      return rows.map((row) => row.turnId as TurnId);
    },
    async loadTurnsWithBlocks(turnIds): Promise<Map<TurnId, HydratedTurn>> {
      const { turnById, blocksByTurn } = await loadTurnsAndBlocks(turns(), turnIds);
      const hydrated = new Map<TurnId, HydratedTurn>();
      for (const [id, turn] of turnById) {
        hydrated.set(id as TurnId, { turn, blocks: blocksByTurn.get(id) ?? [] });
      }
      return hydrated;
    },
    async findFirstUnsettledTranscriptTurn(spans) {
      if (spansLeafIds(spans).length === 0) return null;
      const result = await turns().execute(transcriptUnsettledTurnsSql(spans));
      const [row] = Array.from(result as unknown as Iterable<{ id: string }>);
      return row
        ? await turns()
            .select()
            .from(schema.turns)
            .where(eq(schema.turns.id, row.id))
            .then(([turn]) => (turn ? mapTurn(turn) : null))
        : null;
    },
    async hasTranscriptPosition(spans, position) {
      if (spansLeafIds(spans).length === 0) return false;
      const result = await turns().execute(sql`
        ${transcriptLineageWithSql(spans)}
        SELECT EXISTS (
          SELECT 1
          FROM live_lineage t
          WHERE t.position = ${position}
            AND NOT ${isForgottenOnLineageSql("t", "live_lineage")}
        ) AS found
      `);
      const [row] = Array.from(result as unknown as Iterable<{ found: boolean }>);
      return row?.found === true;
    },
    async listUnsettledForThread(threadId) {
      const rows = await turns()
        .select()
        .from(schema.turns)
        .where(
          sql`${schema.turns.threadId} = ${threadId}::uuid
            AND ${schema.turns.status} IN ('pending','streaming')
            AND NOT (${schema.turns.role} = 'compaction' AND ${schema.turns.status} = 'pending' AND ${schema.turns.executionId} IS NULL)`,
        )
        .orderBy(asc(schema.turns.position));
      return rows.map(mapTurn);
    },
    async listTranscriptBoundaries(spans) {
      if (spansLeafIds(spans).length === 0) return [];
      const result = await turns().execute(transcriptBoundariesSql(spans));
      const ids = Array.from(result as unknown as Iterable<{ id: string }>).map((row) => row.id);
      if (ids.length === 0) return [];
      const rows = await turns().select().from(schema.turns).where(inArray(schema.turns.id, ids));
      const byId = new Map(rows.map((row) => [row.id, mapTurn(row)]));
      return ids.flatMap((id) => {
        const turn = byId.get(id);
        return turn ? [turn] : [];
      });
    },
    async listUnsettledPrimaryTurns(limit, after) {
      const rows = await turns().execute(sql`
        SELECT t.id, t.thread_id, t.position, t.role, t.status
        FROM turns t
        JOIN threads th ON th.id = t.thread_id
        WHERE th.kind = 'primary'
          AND t.role = 'assistant'
          AND t.status IN ('pending','streaming')
          ${after ? sql`AND (t.thread_id, t.position) > (${after.threadId}::uuid, ${after.position}::int)` : sql``}
        ORDER BY t.thread_id ASC, t.position ASC
        LIMIT ${limit}
      `);
      return Array.from(
        rows as unknown as Iterable<{
          id: string;
          thread_id: string;
          position: number;
          role: Turn["role"];
          status: Turn["status"];
        }>,
      ).map((row) => ({
        id: row.id,
        threadId: row.thread_id as Turn["threadId"],
        position: row.position,
        role: row.role,
        status: row.status,
      }));
    },
  };
}
