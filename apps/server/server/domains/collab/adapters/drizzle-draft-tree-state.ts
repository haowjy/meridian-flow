import { type DraftId, isDraftId } from "@meridian/contracts";
import { classifyFiletype, type Filetype } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import {
  type IdentityStatus,
  LIVE_TREE,
  pendingDocuments,
  pendingFolders,
  type TreeReader,
} from "../../tree/index.js";
import type {
  DraftDocumentTree,
  DraftTreeChange,
  DraftTreeStateReader,
} from "../domain/ports/draft-tree-state.js";

type Row = {
  id: string;
  list_id: string;
  exists_only_in_draft: boolean | null;
  deleted: boolean | null;
  live: boolean;
  binary: boolean;
  file_type: string;
};

export async function draftFolderIds(
  db: Database,
  draftId: DraftId,
  lists: readonly string[],
): Promise<{ id: string; listId: string }[]> {
  if (!isDraftId(draftId) || lists.length === 0) return [];
  const rows = await currentDrizzleDb(db).execute<{ id: string; listId: string }>(sql`
    SELECT p.folder_id::text AS id, p.list_id::text AS "listId"
    FROM (${pendingFolders(sql`${draftId}`)}) p
    WHERE p.list_id IN (${sql.join(
      lists.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})`);
  return [...rows];
}

function movedFrom(live: IdentityStatus | undefined, workUri: string | null): string | null {
  const at =
    live?.kind === "visible"
      ? live.address.uri
      : live?.kind === "deleted"
        ? (live.lastAddress?.uri ?? null)
        : null;
  return at !== null && (live?.kind === "visible" || at !== workUri) ? at : null;
}

export function createDrizzleDraftTreeState(
  db: Database,
  tree: Pick<TreeReader, "identityStatus">,
): DraftTreeStateReader {
  return {
    async read(draftId: DraftId, editedIds = [], onlyIds, lists) {
      if (!isDraftId(draftId) || lists?.length === 0) return [];
      const edited = editedIds.filter(isUuid);
      const only = onlyIds?.filter(isUuid);
      const tx = currentDrizzleDb(db);
      const ids = (list: readonly string[]) =>
        sql.join(
          list.filter(isUuid).map((id) => sql`${id}::uuid`),
          sql`, `,
        );
      const rows = await tx.execute<Row>(sql`
        SELECT d.id::text AS id, coalesce(b.list_id, t.list_id)::text AS list_id, b.exists_only_in_draft, b.deleted,
          t.id IS NOT NULL AS live, coalesce(b.storage_url, t.storage_url) IS NOT NULL AS binary,
          coalesce(b.file_type, t.file_type) AS file_type
        FROM documents d
          LEFT JOIN draft_tree_nodes b
            ON b.id = d.id AND b.draft_id = ${draftId} AND b.changed
          LEFT JOIN tree_nodes t ON t.id = d.id
        WHERE (b.id IS NOT NULL
          OR (t.trash_record IS NULL AND t.id IS NOT NULL
            AND ${edited.length ? sql`d.id IN (${ids(edited)})` : sql`false`}))
          ${lists ? sql`AND coalesce(b.list_id, t.list_id) IN (${ids(lists)})` : sql``}
          ${only ? (only.length ? sql`AND d.id IN (${ids(only)})` : sql`AND false`) : sql``}`);
      const found = [...rows];
      if (found.length === 0) return [];
      const documentIds = found.map((row) => row.id as DocumentId);
      const pending = new Set(
        (
          await tx.execute<{ document_id: string }>(sql`
            SELECT p.document_id::text AS document_id
            FROM (${pendingDocuments(sql`${draftId}`)}) p
            WHERE p.document_id IN (${ids(documentIds)})`)
        ).map((row) => row.document_id),
      );
      const inDraft = await tree.identityStatus({ kind: "draft", draftId }, documentIds);
      const moving = found.filter((row) => row.deleted === false && !row.exists_only_in_draft);
      const inLive = await tree.identityStatus(
        LIVE_TREE,
        moving.map((row) => row.id as DocumentId),
      );
      return found.map((row): DraftDocumentTree => {
        const id = row.id as DocumentId;
        const created = row.exists_only_in_draft === true;
        const change: DraftTreeChange | null =
          row.deleted === null ? null : created ? "created" : row.deleted ? "deleting" : "moving";
        const here = inDraft.get(id);
        const there = inLive.get(id);
        const uri =
          here?.kind === "visible"
            ? here.address.uri
            : here?.kind === "deleted"
              ? (here.lastAddress?.uri ?? null)
              : null;
        return {
          documentId: id,
          listId: row.list_id,
          origin: created ? "created" : "edited",
          isNew: created && row.deleted === false,
          binary: row.binary,
          ...(classifyFiletype(row.file_type).kind !== "unknown"
            ? { filetype: row.file_type as Filetype }
            : {}),
          change,
          pending: pending.has(id),
          uri,
          movedFromUri: change === "moving" ? movedFrom(there, uri) : null,
        };
      });
    },
  };
}
