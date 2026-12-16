import type { TurnId } from "@meridian/contracts/runtime";
import type { Block, Turn } from "@meridian/contracts/threads";
import { SYSTEM_TURN_KINDS } from "@meridian/contracts/threads";
import * as schema from "@meridian/database/schema";
import { asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../../shared/drizzle-transaction.js";
import type {
  ConversationCompactionMarker,
  ConversationSearchCandidate,
  ConversationTurnSegment,
  ConversationWindowEntry,
  RawConversationWindow,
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

// Matches `messageTurnFor` in inbox-context.ts for `intent: "message"` system notifications
// that start or wake a run (child completions and sourced system notifications), excluding
// purely informational `system_update` turns that carry `section` and no `source`.
const systemNotificationTurnSql = sql`(
  t.role = 'system'
  AND t.origin = 'system'
  AND (
    COALESCE(t.metadata->>'kind', '') = 'subagent_update'
    OR (
      COALESCE(t.metadata->>'kind', '') = 'system_update'
      AND COALESCE(t.metadata->>'source', '') <> ''
    )
  )
)`;

const conversationTurnSql = sql`(
  (
    COALESCE(t.metadata->>'kind', '') NOT IN (${sql.join(
      SYSTEM_TURN_KINDS.map((kind) => sql`${kind}`),
      sql`, `,
    )})
    AND (
      (t.role = 'user' AND (t.origin = 'writer' OR (t.origin = 'system' AND t.metadata->>'kind' = 'inbox_message')))
      OR (t.role = 'assistant' AND t.origin = 'assistant')
    )
  )
  OR ${systemNotificationTurnSql}
)`;

function visibleLineageCteSql(spans: readonly TranscriptSpan[]): SQL {
  return sql`
    ${transcriptLineageWithSql(spans)},
    visible_turns AS (
      SELECT t.*
      FROM live_lineage t
      WHERE NOT ${isForgottenOnLineageSql("t", "live_lineage")}
    ),
    conv_turns AS (
      SELECT
        t.id,
        t.position,
        t.role,
        t.status,
        LAG(t.role) OVER (ORDER BY t.position ASC) AS prev_role
      FROM visible_turns t
      WHERE ${conversationTurnSql}
    ),
    numbered_turns AS (
      SELECT
        c.id,
        c.position,
        c.role,
        c.status,
        SUM(
          CASE
            WHEN c.role <> 'assistant' OR c.prev_role IS DISTINCT FROM 'assistant' THEN 1
            ELSE 0
          END
        ) OVER (ORDER BY c.position ASC)::int AS ordinal
      FROM conv_turns c
    ),
    numbered AS (
      SELECT
        nt.ordinal,
        MIN(nt.position)::int AS position,
        MAX(nt.position)::int AS end_position,
        MIN(nt.role) AS role
      FROM numbered_turns nt
      GROUP BY nt.ordinal
    )
  `;
}

type NumberedRow = { ordinal: number; position: number; end_position: number };

function selectAroundWindow(
  leDesc: readonly NumberedRow[],
  gtAsc: readonly NumberedRow[],
  around: number,
  limit: number,
): NumberedRow[] {
  const le = [...leDesc].reverse();
  const hasTarget = le.at(-1)?.ordinal === around;
  if (hasTarget) {
    const beforeAvail = le.length - 1;
    const beforeTarget = Math.floor((limit - 1) / 2);
    const afterTarget = limit - 1 - beforeTarget;
    let takeBefore = Math.min(beforeAvail, beforeTarget);
    let takeAfter = Math.min(gtAsc.length, afterTarget);
    let leftover = limit - 1 - takeBefore - takeAfter;
    if (leftover > 0 && takeAfter < gtAsc.length) {
      const add = Math.min(leftover, gtAsc.length - takeAfter);
      takeAfter += add;
      leftover -= add;
    }
    if (leftover > 0 && takeBefore < beforeAvail) {
      takeBefore += Math.min(leftover, beforeAvail - takeBefore);
    }
    return [...le.slice(le.length - 1 - takeBefore), ...gtAsc.slice(0, takeAfter)];
  }
  const beforeTarget = Math.floor(limit / 2);
  const afterTarget = limit - beforeTarget;
  let takeBefore = Math.min(le.length, beforeTarget);
  let takeAfter = Math.min(gtAsc.length, afterTarget);
  let leftover = limit - takeBefore - takeAfter;
  if (leftover > 0 && takeAfter < gtAsc.length) {
    const add = Math.min(leftover, gtAsc.length - takeAfter);
    takeAfter += add;
    leftover -= add;
  }
  if (leftover > 0 && takeBefore < le.length) {
    takeBefore += Math.min(leftover, le.length - takeBefore);
  }
  return [...le.slice(le.length - takeBefore), ...gtAsc.slice(0, takeAfter)];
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
      .select()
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
  | "readConversationWindow"
  | "searchConversationCandidates"
  | "hasTranscriptTurn"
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
              .select()
              .from(schema.turnBlocks)
              .where(inArray(schema.turnBlocks.turnId, turnIds))
          : blockIds.length === 0
            ? []
            : await turns()
                .select()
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
    async readConversationWindow(input): Promise<RawConversationWindow> {
      if (spansLeafIds(input.spans).length === 0) {
        return {
          totalTurns: 0,
          compactions: [],
          windowCompactions: [],
          entries: [],
          hasEarlier: false,
          hasLater: false,
          clamped: false,
        };
      }
      const cte = visibleLineageCteSql(input.spans);
      const metaResult = await turns().execute(sql`
        ${cte}
        SELECT
          (SELECT count(*)::int FROM numbered) AS total_turns,
          c.id AS compaction_id,
          c.position AS compaction_position,
          ((SELECT count(*)::int FROM numbered n WHERE n.position < c.position) + 1)::int AS start_ordinal
        FROM (SELECT 1) AS _one
        LEFT JOIN visible_turns c
          ON c.role = 'compaction' AND c.status = 'complete'
        ORDER BY c.position ASC
      `);
      const metaRows = Array.from(
        metaResult as unknown as Iterable<{
          total_turns: number;
          compaction_id: string | null;
          compaction_position: number | null;
          start_ordinal: number | null;
        }>,
      );
      const totalTurns = metaRows[0]?.total_turns ?? 0;
      const allCompactions = metaRows.flatMap((row) =>
        row.compaction_id && row.compaction_position !== null && row.start_ordinal !== null
          ? [
              {
                id: row.compaction_id,
                position: row.compaction_position,
                startOrdinal: row.start_ordinal,
              },
            ]
          : [],
      );
      const compactions = allCompactions.map(({ startOrdinal }) => ({ startOrdinal }));

      const { mode } = input;
      const filteredCond = input.userOnly ? sql`n.role = 'user'` : sql`TRUE`;
      let selected: NumberedRow[] = [];
      let clamped = false;

      if (totalTurns > 0) {
        if (mode.kind === "ordinal") {
          const rows = await turns().execute(sql`
            ${cte}
            SELECT n.ordinal, n.position, n.end_position
            FROM numbered n
            WHERE n.ordinal = ${mode.ordinal}
            LIMIT 1
          `);
          selected = Array.from(rows as unknown as Iterable<NumberedRow>);
        } else if (
          mode.kind === "tail" ||
          (mode.kind === "from" && mode.from > totalTurns) ||
          (mode.kind === "around" && mode.around > totalTurns)
        ) {
          clamped = mode.kind !== "tail";
          const rows = await turns().execute(sql`
            ${cte}
            SELECT n.ordinal, n.position, n.end_position
            FROM numbered n
            WHERE ${filteredCond}
            ORDER BY n.ordinal DESC
            LIMIT ${mode.limit}
          `);
          selected = Array.from(rows as unknown as Iterable<NumberedRow>).reverse();
        } else if (mode.kind === "before") {
          const rows = await turns().execute(sql`
            ${cte}
            SELECT n.ordinal, n.position, n.end_position
            FROM numbered n
            WHERE ${filteredCond} AND n.ordinal < ${mode.before}
            ORDER BY n.ordinal DESC
            LIMIT ${mode.limit}
          `);
          selected = Array.from(rows as unknown as Iterable<NumberedRow>).reverse();
        } else if (mode.kind === "from") {
          const rows = await turns().execute(sql`
            ${cte}
            SELECT n.ordinal, n.position, n.end_position
            FROM numbered n
            WHERE ${filteredCond}
              AND n.ordinal >= ${mode.from}
              ${mode.before !== undefined ? sql`AND n.ordinal < ${mode.before}` : sql``}
            ORDER BY n.ordinal ASC
            LIMIT ${mode.limit}
          `);
          selected = Array.from(rows as unknown as Iterable<NumberedRow>);
        } else {
          const rows = await turns().execute(sql`
            ${cte}
            (
              SELECT n.ordinal, n.position, n.end_position, 'le' AS side
              FROM numbered n
              WHERE ${filteredCond} AND n.ordinal <= ${mode.around}
              ORDER BY n.ordinal DESC
              LIMIT ${mode.limit}
            )
            UNION ALL
            (
              SELECT n.ordinal, n.position, n.end_position, 'gt' AS side
              FROM numbered n
              WHERE ${filteredCond} AND n.ordinal > ${mode.around}
              ORDER BY n.ordinal ASC
              LIMIT ${mode.limit}
            )
          `);
          const tagged = Array.from(
            rows as unknown as Iterable<NumberedRow & { side: "le" | "gt" }>,
          );
          selected = selectAroundWindow(
            tagged.filter((row) => row.side === "le"),
            tagged.filter((row) => row.side === "gt"),
            mode.around,
            mode.limit,
          );
        }
      }

      const firstSelected = selected[0];
      const lastSelected = selected.at(-1);
      let hasEarlier = false;
      let hasLater = false;
      if (firstSelected && lastSelected && mode.kind !== "ordinal") {
        const navResult = await turns().execute(sql`
          ${cte}
          SELECT
            EXISTS (SELECT 1 FROM numbered n WHERE ${filteredCond} AND n.ordinal < ${firstSelected.ordinal}) AS has_earlier,
            EXISTS (SELECT 1 FROM numbered n WHERE ${filteredCond} AND n.ordinal > ${lastSelected.ordinal}) AS has_later
        `);
        const [nav] = Array.from(
          navResult as unknown as Iterable<{ has_earlier: boolean; has_later: boolean }>,
        );
        hasEarlier = nav?.has_earlier === true;
        hasLater = nav?.has_later === true;
      }

      const windowCompactionRefs =
        mode.kind === "ordinal"
          ? []
          : firstSelected && lastSelected
            ? allCompactions.filter(
                (c) =>
                  c.startOrdinal >= firstSelected.ordinal &&
                  (c.startOrdinal <= lastSelected.ordinal ||
                    (lastSelected.ordinal === totalTurns && c.startOrdinal === totalTurns + 1)),
              )
            : totalTurns === 0
              ? allCompactions
              : [];

      let systemTurnRows: { id: string; position: number }[] = [];
      if (input.includeSystemMessages && mode.kind !== "ordinal") {
        if (firstSelected && lastSelected) {
          const lowerCond =
            firstSelected.ordinal === 1
              ? sql`t.position > 0`
              : sql`t.position > COALESCE((SELECT max(n.end_position) FROM numbered n WHERE n.ordinal < ${firstSelected.ordinal}), 0)`;
          const upperCond =
            lastSelected.ordinal === totalTurns
              ? sql`TRUE`
              : sql`t.position < ${lastSelected.end_position}`;
          const sysResult = await turns().execute(sql`
            ${cte}
            SELECT t.id, t.position
            FROM visible_turns t
            WHERE NOT ${conversationTurnSql}
              AND t.role <> 'compaction'
              AND ${lowerCond}
              AND ${upperCond}
            ORDER BY t.position ASC
          `);
          systemTurnRows = Array.from(
            sysResult as unknown as Iterable<{ id: string; position: number }>,
          );
        } else if (totalTurns === 0) {
          const sysResult = await turns().execute(sql`
            ${cte}
            SELECT t.id, t.position
            FROM visible_turns t
            WHERE NOT ${conversationTurnSql}
              AND t.role <> 'compaction'
            ORDER BY t.position ASC
          `);
          systemTurnRows = Array.from(
            sysResult as unknown as Iterable<{ id: string; position: number }>,
          );
        }
      }

      let memberRows: { id: string; ordinal: number; position: number }[] = [];
      if (selected.length > 0) {
        const membersResult = await turns().execute(sql`
          ${cte}
          SELECT nt.id, nt.ordinal, nt.position
          FROM numbered_turns nt
          WHERE nt.ordinal IN (${sql.join(
            selected.map((row) => sql`${row.ordinal}`),
            sql`, `,
          )})
          ORDER BY nt.position ASC
        `);
        memberRows = Array.from(
          membersResult as unknown as Iterable<{ id: string; ordinal: number; position: number }>,
        );
      }

      const allTurnIds = [
        ...memberRows.map((row) => row.id),
        ...systemTurnRows.map((row) => row.id),
        ...windowCompactionRefs.map((row) => row.id),
      ];
      const { turnById, blocksByTurn } = await loadTurnsAndBlocks(turns(), allTurnIds);

      const membersByOrdinal = new Map<number, string[]>();
      for (const row of memberRows) {
        const list = membersByOrdinal.get(row.ordinal) ?? [];
        list.push(row.id);
        membersByOrdinal.set(row.ordinal, list);
      }

      const entries: ConversationWindowEntry[] = [
        ...selected.flatMap((row): ConversationWindowEntry[] => {
          const segments: ConversationTurnSegment[] = (
            membersByOrdinal.get(row.ordinal) ?? []
          ).flatMap((id) => {
            const turn = turnById.get(id);
            return turn ? [{ turn, blocks: blocksByTurn.get(id) ?? [] }] : [];
          });
          const last = segments.at(-1);
          return last ? [{ ordinal: row.ordinal, turn: last.turn, segments }] : [];
        }),
        ...systemTurnRows.flatMap((row): ConversationWindowEntry[] => {
          const turn = turnById.get(row.id);
          return turn
            ? [{ turn, segments: [{ turn, blocks: blocksByTurn.get(row.id) ?? [] }] }]
            : [];
        }),
      ].sort(
        (left, right) =>
          (left.segments[0]?.turn.position ?? left.turn.position) -
          (right.segments[0]?.turn.position ?? right.turn.position),
      );

      const windowCompactions: ConversationCompactionMarker[] = windowCompactionRefs.flatMap(
        (ref) => {
          const turn = turnById.get(ref.id);
          return turn
            ? [{ turn, blocks: blocksByTurn.get(ref.id) ?? [], startOrdinal: ref.startOrdinal }]
            : [];
        },
      );

      return {
        totalTurns,
        compactions,
        windowCompactions,
        entries,
        hasEarlier,
        hasLater,
        clamped,
      };
    },
    async searchConversationCandidates(input): Promise<ConversationSearchCandidate[]> {
      if (
        spansLeafIds(input.spans).length === 0 ||
        input.blockTypes.length === 0 ||
        input.limit <= 0
      ) {
        return [];
      }
      const cte = visibleLineageCteSql(input.spans);
      const conditions: SQL[] = [];
      if (input.userOnly) conditions.push(sql`n.role = 'user'`);
      if (input.from !== undefined) conditions.push(sql`n.ordinal >= ${input.from}`);
      if (input.before !== undefined) conditions.push(sql`n.ordinal < ${input.before}`);
      if (input.afterOrdinal !== undefined) conditions.push(sql`n.ordinal > ${input.afterOrdinal}`);
      const blockTypeSql = sql.join(
        input.blockTypes.map((type) => sql`${type}`),
        sql`, `,
      );
      conditions.push(sql`EXISTS (
        SELECT 1
        FROM numbered_turns nt
        JOIN turn_blocks b ON b.turn_id = nt.id
        WHERE nt.ordinal = n.ordinal
          AND b.block_type IN (${blockTypeSql})
          AND (
            strpos(lower(COALESCE(b.model_text, '')), lower(${input.query})) > 0
            OR strpos(lower(COALESCE(b.content::text, '')), lower(${input.query})) > 0
          )
      )`);
      const rows = await turns().execute(sql`
        ${cte}
        SELECT n.ordinal
        FROM numbered n
        WHERE ${sql.join(conditions, sql` AND `)}
        ORDER BY n.ordinal ASC
        LIMIT ${input.limit}
      `);
      const matched = Array.from(rows as unknown as Iterable<{ ordinal: number }>);
      if (matched.length === 0) return [];
      const membersResult = await turns().execute(sql`
        ${cte}
        SELECT nt.id, nt.ordinal, nt.position
        FROM numbered_turns nt
        WHERE nt.ordinal IN (${sql.join(
          matched.map((row) => sql`${row.ordinal}`),
          sql`, `,
        )})
        ORDER BY nt.position ASC
      `);
      const memberRows = Array.from(
        membersResult as unknown as Iterable<{ id: string; ordinal: number; position: number }>,
      );
      const { turnById, blocksByTurn } = await loadTurnsAndBlocks(
        turns(),
        memberRows.map((row) => row.id),
      );
      const membersByOrdinal = new Map<number, string[]>();
      for (const row of memberRows) {
        const list = membersByOrdinal.get(row.ordinal) ?? [];
        list.push(row.id);
        membersByOrdinal.set(row.ordinal, list);
      }
      return matched.flatMap((row) => {
        const segments: ConversationTurnSegment[] = (
          membersByOrdinal.get(row.ordinal) ?? []
        ).flatMap((id) => {
          const turn = turnById.get(id);
          return turn ? [{ turn, blocks: blocksByTurn.get(id) ?? [] }] : [];
        });
        const last = segments.at(-1);
        return last ? [{ ordinal: row.ordinal, turn: last.turn, segments }] : [];
      });
    },
    async hasTranscriptTurn(spans, turnId) {
      if (spansLeafIds(spans).length === 0) return false;
      const result = await turns().execute(sql`
        ${transcriptLineageWithSql(spans)}
        SELECT EXISTS (
          SELECT 1
          FROM live_lineage t
          WHERE t.id = ${turnId}::uuid
            AND NOT ${isForgottenOnLineageSql("t", "live_lineage")}
        ) AS found
      `);
      const [row] = Array.from(result as unknown as Iterable<{ found: boolean }>);
      return row?.found === true;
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
