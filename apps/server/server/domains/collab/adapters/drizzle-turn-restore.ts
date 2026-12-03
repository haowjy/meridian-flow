import { type RoomPart, undoInRooms } from "@meridian/agent-edit/integration";
import type {
  CommandId,
  DocumentId,
  DraftId,
  EditOrigin,
  ThreadId,
  TurnId,
} from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import { loroRoomName } from "@meridian/contracts/protocol";
import {
  commands,
  documentEditParts,
  documentEdits,
  draftTreeNodes,
  treeEditReceipts,
  treeNodeIds,
} from "@meridian/database/schema";
import type { RoomDocs, StoredEdit } from "@meridian/document-model";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import { newestDrafted, pendingRecords } from "@meridian/project-tree";
import { and, desc, eq, isNotNull, type SQL, sql } from "drizzle-orm";
import type { DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { listIdOf, type TreeListStore, treeListById } from "../../tree/index.js";
import type { DraftTreeList } from "./drizzle-draft-tree-lists.js";

export type RestorePart = RoomPart & {
  documentId: DocumentId;
  editId: string;
  ordinal: number;
  origin: EditOrigin;
};

export type RestorePlan = {
  parts: RestorePart[];
  records: string[];
};

type TreeReader = Pick<TreeListStore, "read">;

const onlyInDraft = (draft: DraftId, node: unknown) => sql`EXISTS (
  SELECT 1 FROM ${draftTreeNodes} n
  WHERE n.draft_id = ${draft} AND n.id = ${node} AND n.exists_only_in_draft)`;

const notTakenBack = (ownTurn?: TurnId) => sql`NOT EXISTS (
  SELECT 1 FROM ${documentEditParts} u JOIN ${documentEdits} e ON e.id = u.edit_id
  WHERE (e.kind = 'undo' OR (e.kind = 'revert' AND e.actor = 'human'))
    ${ownTurn ? sql`AND e.turn_id IS DISTINCT FROM ${ownTurn}` : sql``}
    AND u.targets @> jsonb_build_array(jsonb_build_object(
      'editId', ${documentEditParts.editId}::text, 'ordinal', ${documentEditParts.ordinal})))`;

export async function restorePlan(
  tx: DrizzleDb,
  treeLists: TreeReader,
  turn: TurnId,
  draft: DraftId,
  list: DraftTreeList,
): Promise<RestorePlan> {
  const listId = await listIdOf(tx, list);
  if (!listId) return { parts: [], records: [] };
  const tree = await pendingOfTurn(tx, treeLists, turn, draft, list, listId);
  const gone = new Set<string>(tree.created);
  const parts = (
    await standingParts(
      tx,
      and(
        eq(documentEdits.turnId, turn),
        sql`EXISTS (SELECT 1 FROM ${treeNodeIds} n WHERE n.id = ${documentEdits.documentId} AND n.list_id = ${listId}::uuid)`,
        sql`${documentEditParts.origin}->>'draftId' = ${draft}`,
        sql`(${documentEditParts.origin}->>'kind' = 'fork' OR ${onlyInDraft(draft, documentEdits.documentId)})`,
      ),
      notTakenBack(turn),
    )
  ).filter((part) => !gone.has(part.documentId));
  return { parts, records: tree.records };
}

export function restoredParts(tx: DrizzleDb, press: CommandId): Promise<RestorePart[]> {
  return standingParts(
    tx,
    and(
      eq(documentEdits.commandId, press),
      eq(documentEdits.kind, "undo"),
      eq(documentEdits.actor, "human"),
    ),
    notTakenBack(),
  );
}

async function standingParts(
  tx: DrizzleDb,
  where: SQL | undefined,
  stands: SQL,
): Promise<RestorePart[]> {
  const rows = await tx
    .select({
      documentId: documentEdits.documentId,
      editId: documentEditParts.editId,
      ordinal: documentEditParts.ordinal,
      origin: documentEditParts.origin,
      edit: documentEditParts.edit,
    })
    .from(documentEditParts)
    .innerJoin(documentEdits, eq(documentEdits.id, documentEditParts.editId))
    .where(and(where, isNotNull(documentEditParts.edit), stands))
    .orderBy(desc(documentEditParts.id));
  return rows.map((row) => {
    const documentId = row.documentId as DocumentId;
    return {
      ...row,
      documentId,
      room: roomOfOrigin(row.origin, documentId),
      edit: row.edit as StoredEdit,
    };
  });
}

async function pendingOfTurn(
  tx: DrizzleDb,
  treeLists: TreeReader,
  turn: TurnId,
  draft: DraftId,
  list: DraftTreeList,
  listId: string,
): Promise<{ records: string[]; created: DocumentId[] }> {
  const receipts = await tx
    .select({ records: treeEditReceipts.records })
    .from(treeEditReceipts)
    .where(
      and(
        eq(treeEditReceipts.turnId, turn),
        eq(treeEditReceipts.kind, "write"),
        eq(treeEditReceipts.draftId, draft),
        sql`EXISTS (SELECT 1 FROM ${treeNodeIds} n WHERE n.id = ${treeEditReceipts.nodeId} AND n.list_id = ${listId}::uuid)`,
      ),
    );
  const ids = receipts.flatMap((receipt) => receipt.records.map((entry) => entry.record));
  if (!ids.length) return { records: [], created: [] };
  return treeLists.read({
    lists: [list],
    view: ([{ writer }]) => {
      const newest = new Set([...newestDrafted(writer.doc, ids).values()].map((r) => r.id));
      const pending = pendingRecords(writer.doc, draft).filter((record) => newest.has(record.id));
      return {
        records: pending.map((record) => record.id),
        created: pending.flatMap((record) =>
          record.type === "create" ? [record.node as DocumentId] : [],
        ),
      };
    },
  });
}

export async function readRooms(
  rooms: Pick<DocumentRooms<DrizzleDb>, "read">,
  parts: readonly RoomPart[],
): Promise<Map<string, RoomDocs>> {
  const copies = new Map<string, RoomDocs>();
  try {
    for (const { room } of parts) {
      const name = loroRoomName(room);
      if (!copies.has(name)) copies.set(name, await rooms.read(room));
    }
  } catch (cause) {
    for (const copy of copies.values()) copy.free();
    throw cause;
  }
  return copies;
}

export async function turnHasHomeEdits(
  tx: DrizzleDb,
  { threadId, turnId }: { threadId: ThreadId; turnId: TurnId },
  userId: string,
): Promise<boolean> {
  const [row] = await tx.execute<{ found: boolean }>(sql`
    SELECT EXISTS (
      SELECT 1 FROM document_edits e JOIN documents d ON d.id = e.document_id
      WHERE e.thread_id = ${threadId} AND e.turn_id = ${turnId} AND d.user_id = ${userId}
      UNION ALL
      SELECT 1 FROM tree_edit_receipts r JOIN tree_node_ids n ON n.id = r.node_id
        JOIN users u ON u.tree_list_id = n.list_id
      WHERE r.thread_id = ${threadId} AND r.turn_id = ${turnId}
        AND r.kind = 'write' AND u.id = ${userId}
    ) AS found`);
  return row?.found === true;
}

export async function draftsTouchedByTurn(tx: DrizzleDb, turn: TurnId): Promise<DraftId[]> {
  const drafted = await tx.execute<{ draft: string }>(sql`
    SELECT DISTINCT p.origin->>'draftId' AS draft
      FROM ${documentEditParts} p JOIN ${documentEdits} e ON e.id = p.edit_id
      WHERE e.turn_id = ${turn} AND p.origin->>'draftId' IS NOT NULL
        AND EXISTS (SELECT 1 FROM drafts d WHERE d.id = p.origin->>'draftId')
    UNION
    SELECT DISTINCT r.draft_id FROM ${treeEditReceipts} r
      WHERE r.turn_id = ${turn} AND r.kind = 'write' AND r.draft_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM drafts d WHERE d.id = r.draft_id)
    ORDER BY 1`);
  return drafted.map(({ draft }) => draft as DraftId);
}

export async function listsTouchedByTurn(
  tx: DrizzleDb,
  turn: TurnId,
  draft: DraftId,
): Promise<DraftTreeList[]> {
  const rows = await tx.execute<{ list_id: string }>(sql`
    SELECT n.list_id::text
    FROM document_edits e JOIN document_edit_parts p ON p.edit_id = e.id
      JOIN tree_node_ids n ON n.id = e.document_id
    WHERE e.turn_id = ${turn} AND p.origin->>'draftId' = ${draft}
    UNION
    SELECT n.list_id::text
    FROM tree_edit_receipts r JOIN tree_node_ids n ON n.id = r.node_id
    WHERE r.turn_id = ${turn} AND r.draft_id = ${draft} AND r.kind = 'write'`);
  const lists = await Promise.all(rows.map(({ list_id }) => treeListById(tx, list_id)));
  return lists.filter((list) => list?.kind === "project" || list?.kind === "account");
}

export async function restoreStates(
  tx: DrizzleDb,
  rooms: Pick<DocumentRooms<DrizzleDb>, "read">,
  treeLists: TreeReader,
  turn: TurnId,
): Promise<{ offered: DraftId[]; restored: { draft: DraftId; press: CommandId }[] }> {
  const drafted = await draftsTouchedByTurn(tx, turn);
  const offered: DraftId[] = [];
  const restored: { draft: DraftId; press: CommandId }[] = [];
  for (const draft of drafted) {
    const press = await pressInForce(tx, turn, draft);
    if (press) {
      restored.push({ draft: draft, press });
      continue;
    }
    for (const list of await listsTouchedByTurn(tx, turn, draft)) {
      const plan = await restorePlan(tx, treeLists, turn, draft, list);
      if (plan.records.length || (await someStands(rooms, plan))) {
        offered.push(draft);
        break;
      }
    }
  }
  return { offered, restored };
}

async function someStands(
  rooms: Pick<DocumentRooms<DrizzleDb>, "read">,
  plan: RestorePlan,
): Promise<boolean> {
  if (!plan.parts.length) return false;
  const copies = await readRooms(rooms, plan.parts);
  try {
    for (const copy of copies.values()) if (copy.live) copy.forward();
    return (
      undoInRooms(plan.parts, (room) => copies.get(loroRoomName(room)) as RoomDocs).rooms.length > 0
    );
  } finally {
    for (const copy of copies.values()) copy.free();
  }
}

async function pressInForce(
  tx: DrizzleDb,
  turn: TurnId,
  draft: DraftId,
): Promise<CommandId | null> {
  const [row] = await tx
    .select({ id: commands.id })
    .from(commands)
    .where(
      and(
        eq(commands.kind, "press"),
        sql`${commands.outcome}->>'status' = 'done'`,
        sql`${commands.outcome}->'result'->>'verdict' = 'restore'`,
        sql`${commands.outcome}->'result'->'scope'->>'turn' = ${turn}`,
        sql`${commands.outcome}->'result'->'scope'->>'draft' = ${draft}`,
        sql`(jsonb_array_length(${commands.outcome}->'result'->'documents') > 0
          OR jsonb_array_length(${commands.outcome}->'result'->'items') > 0)`,
        sql`NOT EXISTS (SELECT 1 FROM ${commands} u WHERE u.kind = 'unpress'
          AND u.outcome->>'status' = 'done'
          AND u.outcome->'result'->>'pressCommandId' = ${commands.id}::text)`,
      ),
    )
    .orderBy(desc(commands.createdAt))
    .limit(1);
  return row?.id ?? null;
}

export const roomOfOrigin = (origin: EditOrigin, documentId: DocumentId): DocumentRoom =>
  origin.kind === "fork"
    ? { kind: "fork", draftId: origin.draftId as DraftId, documentId }
    : { kind: "live", documentId };
