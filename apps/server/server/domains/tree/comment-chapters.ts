import type { LoroDocument } from "@meridian/agent-edit/integration";
import type { DocumentId, TreeListId } from "@meridian/contracts";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { firstBodyParagraphLink } from "@meridian/markup/links";
import { and, eq } from "drizzle-orm";
import { documentLinkTargets } from "../../shared/document-link-meanings.js";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { chainPrefix, loadFolderChains } from "./tree-addresses.js";
import { type TreeView, visibleDocuments } from "./tree-relations.js";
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
    const tx = currentDrizzleDb(db);
    const visible = visibleDocuments(view);
    const rows = await tx
      .select()
      .from(visible)
      .where(
        and(
          eq(visible.listId, listId),
          eq(visible.fileType, "markdown"),
          eq(visible.kindInTree, "comment"),
        ),
      )
      .orderBy(visible.id);
    if (!rows.length) return [];
    const chains = await loadFolderChains(
      tx,
      rows.map((row) => row.folderId),
      view,
    );
    return rows.map(
      (row): VisibleDocument => ({
        id: row.id,
        listId: row.listId,
        folderId: row.folderId,
        name: row.name,
        segment: row.segment,
        extension: row.extension,
        fileType: row.fileType,
        storageUrl: row.storageUrl,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        hasPreview: row.hasPreview,
        metadata: row.metadata,
        rank: row.rank,
        locationVersion: row.locationVersion,
        updatedAt: row.updatedAt,
        path:
          chainPrefix(row.folderId === null ? [] : (chains.get(row.folderId) ?? [])) + row.segment,
      }),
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
