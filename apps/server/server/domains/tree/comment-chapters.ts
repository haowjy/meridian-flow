import type { LoroDocument } from "@meridian/agent-edit/integration";
import type { DocumentId, TreeListId } from "@meridian/contracts";
import { COMMENT_FOLDER, classifyDocumentKind } from "@meridian/contracts/address";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { firstBodyParagraphLink } from "@meridian/markup/links";
import { and, eq, sql } from "drizzle-orm";
import { documentLinkTargets } from "../../shared/document-link-meanings.js";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { type TreeView, visibleDocuments, visibleFoldersSql } from "./tree-relations.js";
import { createTreeReader, type VisibleDocument } from "./tree-view.js";

export type ReadCommentRoom = <T>(
  room: DocumentRoom,
  read: (doc: LoroDocument) => Promise<T>,
) => Promise<T>;

export function isWritingComment(doc: VisibleDocument) {
  return doc.fileType === "markdown" && classifyDocumentKind(doc.path) === "comment";
}

export function createCommentChapters(db: Database, readRoom: ReadCommentRoom) {
  const tree = createTreeReader(db);

  async function files(view: TreeView, listId: TreeListId, owners?: readonly VisibleDocument[]) {
    if (owners && !owners.length) return [];
    const visible = visibleDocuments(view);
    const folders = visibleFoldersSql(view);
    const folderIds = owners
      ? [...new Set(owners.flatMap(({ folderId }) => (folderId ? [folderId] : [])))]
      : null;
    const parents =
      folderIds === null
        ? sql``
        : folderIds.length === 0
          ? sql`AND f.parent_id IS NULL`
          : sql`AND (f.parent_id IS NULL OR f.parent_id IN (
              WITH RECURSIVE ancestors AS (
                SELECT parent.id, parent.parent_id FROM ${folders} parent
                WHERE parent.id IN (${sql.join(
                  folderIds.map((id) => sql`${id}`),
                  sql`, `,
                )})
                UNION
                SELECT parent.id, parent.parent_id FROM ancestors child CROSS JOIN LATERAL (
                  SELECT p.id, p.parent_id FROM ${folders} p WHERE p.id = child.parent_id OFFSET 0
                ) parent
              ) SELECT id FROM ancestors
            ))`;
    const rows = await currentDrizzleDb(db)
      .select({ id: visible.id })
      .from(visible)
      .where(
        and(
          eq(visible.listId, listId),
          eq(visible.fileType, "markdown"),
          sql`${visible.folderId} IN (
          WITH RECURSIVE comment_folders AS (
            SELECT f.id FROM ${folders} f
            WHERE f.list_id = ${listId} AND f.name = ${COMMENT_FOLDER} ${parents}
            UNION
            SELECT child.id FROM comment_folders parent CROSS JOIN LATERAL (
              SELECT f.id FROM ${folders} f
              WHERE f.list_id = ${listId} AND f.parent_id = parent.id OFFSET 0
            ) child
          )
          SELECT id FROM comment_folders
        )`,
        ),
      )
      .orderBy(visible.id);
    const found = await Promise.all(rows.map(({ id }) => tree.findById(view, id)));
    return found.flatMap((entry) =>
      entry.kind === "found" && isWritingComment(entry.document) ? [entry.document] : [],
    );
  }

  function read<T>(
    view: TreeView,
    documentId: DocumentId,
    inspect: (doc: LoroDocument) => Promise<T>,
  ) {
    return readRoom(
      view.kind === "draft"
        ? { kind: "fork", draftId: view.draftId, documentId }
        : { kind: "live", documentId },
      inspect,
    );
  }

  async function chapters(
    view: TreeView,
    comments: readonly VisibleDocument[],
  ): Promise<Map<DocumentId, DocumentId>> {
    const result = new Map<DocumentId, DocumentId>();
    if (!comments.length) return result;
    const refsByComment = await Promise.all(
      comments.map(async (comment) => {
        const link = await read(view, comment.id, async (room) =>
          firstBodyParagraphLink(room.project().map(({ node }) => node)),
        );
        return { id: comment.id, ref: link?.attrs.ref ?? null };
      }),
    );
    const refs = refsByComment.flatMap(({ ref }) => (ref ? [ref] : []));
    if (!refs.length) return result;
    const targets = await documentLinkTargets(currentDrizzleDb(db), view, refs);
    const targetIds = [...new Set(targets.values())];
    const found = await Promise.all(targetIds.map((id) => tree.findById(view, id)));
    const visibleTargets = new Set<DocumentId>(
      found.flatMap((entry) =>
        entry.kind === "found" && !isWritingComment(entry.document) ? [entry.document.id] : [],
      ),
    );
    for (const { id, ref } of refsByComment) {
      const target = ref ? targets.get(ref) : undefined;
      if (target && visibleTargets.has(target)) {
        result.set(id, target);
      }
    }
    return result;
  }

  async function ownedBy(
    view: TreeView,
    listId: TreeListId,
    ownerIds: readonly DocumentId[],
  ): Promise<Map<DocumentId, DocumentId>> {
    const result = new Map<DocumentId, DocumentId>();
    if (!ownerIds.length) return result;
    const foundOwners = await Promise.all(ownerIds.map((id) => tree.findById(view, id)));
    const owners = foundOwners.flatMap((entry) =>
      entry.kind === "found" && !isWritingComment(entry.document) ? [entry.document] : [],
    );
    if (!owners.length) return result;
    const ownerSet = new Set(owners.map(({ id }) => id));
    const candidates = await files(view, listId, owners);
    if (!candidates.length) return result;
    const ownership = await chapters(view, candidates);
    for (const [commentId, ownerId] of ownership) {
      if (ownerSet.has(ownerId)) result.set(commentId, ownerId);
    }
    return result;
  }

  return { files, chapters, ownedBy };
}
