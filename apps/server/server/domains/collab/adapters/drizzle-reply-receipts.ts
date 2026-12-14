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
  documentEditParts,
  documentEdits,
  documents,
  treeEditReceipts,
  treeNodeIds,
  treeNodes,
  turns,
} from "@meridian/database/schema";
import type { RoomDocs, StoredEdit } from "@meridian/document-model";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import { newestDrafted, pendingRecords } from "@meridian/project-tree";
import { and, desc, eq, isNotNull, isNull, type SQL, sql } from "drizzle-orm";
import type { DrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { TreeListStore } from "../../tree/index.js";
import type { DraftTreeList } from "./drizzle-draft-tree-lists.js";

export type ReceiptPart = RoomPart & {
  documentId: DocumentId;
  editId: string;
  ordinal: number;
  origin: EditOrigin;
};

type TreeReader = Pick<TreeListStore, "read">;

const notTakenBack = (ownTurn?: TurnId) => sql`NOT EXISTS (
  SELECT 1 FROM ${documentEditParts} u JOIN ${documentEdits} e ON e.id = u.edit_id
  WHERE (e.kind = 'undo' OR (e.kind = 'revert' AND e.actor = 'human'))
    ${ownTurn ? sql`AND e.turn_id IS DISTINCT FROM ${ownTurn}` : sql``}
    AND u.targets @> jsonb_build_array(jsonb_build_object(
      'editId', ${documentEditParts.editId}::text, 'ordinal', ${documentEditParts.ordinal})))`;

export function commandParts(tx: DrizzleDb, press: CommandId): Promise<ReceiptPart[]> {
  return standingParts(
    tx,
    and(eq(documentEdits.commandId, press), eq(documentEdits.actor, "human")),
    notTakenBack(),
  );
}

async function standingParts(
  tx: DrizzleDb,
  where: SQL | undefined,
  stands: SQL,
): Promise<ReceiptPart[]> {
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

export async function pendingOfTurn(
  tx: DrizzleDb,
  treeLists: TreeReader,
  turn: TurnId,
  draft: DraftId,
  list: DraftTreeList,
  listId: string,
): Promise<string[]> {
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
  if (!ids.length) return [];
  return treeLists.read({
    lists: [list],
    view: ([{ writer }]) => {
      const newest = new Set([...newestDrafted(writer.doc, ids).values()].map((r) => r.id));
      return pendingRecords(writer.doc, draft)
        .filter((record) => newest.has(record.id))
        .map((record) => record.id);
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

function replyPartsWhere(thread: ThreadId, turn: TurnId): SQL | undefined {
  const draft = sql`${documentEditParts.origin}->>'draftId'`;
  return and(
    eq(documentEdits.threadId, thread),
    eq(documentEdits.turnId, turn),
    sql`(${documentEdits.kind} <> 'undo' OR ${documentEdits.actor} = 'human' OR EXISTS (
      SELECT 1 FROM ${documentEdits} original
      WHERE original.turn_id = ${turn}
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(${documentEditParts.targets}) target
          WHERE target->>'editId' = original.id::text
        )
    ))`,
    sql`(
      (${draft} IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM ${treeEditReceipts} r
          WHERE r.turn_id = ${turn} AND r.thread_id = ${thread}
            AND r.kind = 'write' AND r.op = 'create' AND r.node_id = ${documentEdits.documentId})
        AND NOT EXISTS (
          SELECT 1 FROM ${treeNodes} n WHERE n.id = ${documentEdits.documentId}
            AND n.trash_record IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM ${documents} d WHERE d.id = ${documentEdits.documentId}
            AND d.content_purged_at IS NOT NULL))
      OR (EXISTS (SELECT 1 FROM drafts d WHERE d.id = ${draft} AND d.deleted_at IS NULL) AND
      ${documentEditParts.origin}->>'kind' = 'fork'))`,
  );
}

export function replyParts(tx: DrizzleDb, thread: ThreadId, turn: TurnId) {
  return standingParts(tx, replyPartsWhere(thread, turn), notTakenBack(turn));
}

export async function hasCompactedReplyParts(
  tx: DrizzleDb,
  thread: ThreadId,
  turn: TurnId,
): Promise<boolean> {
  const [row] = await tx
    .select({ id: documentEditParts.id })
    .from(documentEditParts)
    .innerJoin(documentEdits, eq(documentEdits.id, documentEditParts.editId))
    .where(and(replyPartsWhere(thread, turn), isNull(documentEditParts.edit), notTakenBack(turn)))
    .limit(1);
  return Boolean(row);
}

export async function replyUndoCommand(tx: DrizzleDb, turn: TurnId) {
  const [row] = await tx
    .select({ commandId: turns.replyUndoCommandId })
    .from(turns)
    .where(eq(turns.id, turn));
  return row?.commandId ?? null;
}

export async function replyTreeParts(
  tx: DrizzleDb,
  source: { turn: TurnId; thread: ThreadId } | { commandId: CommandId },
) {
  return tx
    .select()
    .from(treeEditReceipts)
    .where(
      "commandId" in source
        ? and(eq(treeEditReceipts.commandId, source.commandId), eq(treeEditReceipts.kind, "undo"))
        : and(
            eq(treeEditReceipts.turnId, source.turn),
            eq(treeEditReceipts.threadId, source.thread),
            sql`${treeEditReceipts.kind} IN ('write', 'redo') AND NOT EXISTS (
          SELECT 1 FROM ${treeEditReceipts} u WHERE u.reverses = ${treeEditReceipts.id})`,
          ),
    )
    .orderBy(desc(treeEditReceipts.seq));
}

export async function replyTextState(
  rooms: Pick<DocumentRooms<DrizzleDb>, "read">,
  parts: readonly ReceiptPart[],
): Promise<{ undoable: boolean; compacted: boolean }> {
  if (parts.length === 0) return { undoable: false, compacted: false };
  const copies = await readRooms(rooms, parts);
  try {
    for (const copy of copies.values()) if (copy.live) copy.forward();
    const result = undoInRooms(parts, (room) => copies.get(loroRoomName(room)) as RoomDocs);
    return { undoable: result.rooms.length > 0, compacted: result.compacted.size > 0 };
  } finally {
    for (const copy of copies.values()) copy.free();
  }
}

export const roomOfOrigin = (origin: EditOrigin, documentId: DocumentId): DocumentRoom =>
  origin.kind === "fork"
    ? { kind: "fork", draftId: origin.draftId as DraftId, documentId }
    : { kind: "live", documentId };
