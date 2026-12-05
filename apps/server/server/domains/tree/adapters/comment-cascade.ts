import type { DocumentId, TreeListId } from "@meridian/contracts";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import type { Database } from "@meridian/database";
import {
  deleteCovering,
  LIVE,
  SYSTEM_ACTOR,
  type TreeRecord,
  type TreeWriter,
} from "@meridian/project-tree";
import { createCommentChapters, type ReadCommentRoom } from "../comment-chapters.js";
import { LIVE_TREE } from "../tree-relations.js";

function insideCommentFolder(view: ReturnType<TreeWriter["view"]>, parentId: string): boolean {
  for (let at = view.nodes.get(parentId); at; at = view.nodes.get(at.parent)) {
    if (at.kind === "folder" && at.name === COMMENT_FOLDER) return true;
  }
  return false;
}

export async function attachOwnedComments(
  db: Database,
  writer: TreeWriter,
  listId: string,
  readRoom: ReadCommentRoom,
  records: readonly TreeRecord[],
) {
  const deletes = new Set(
    records.flatMap((record) =>
      record.type === "delete" && record.draft === null && !record.attachedTo ? [record.id] : [],
    ),
  );
  if (!deletes.size) return;
  const view = writer.view(LIVE);
  const covered = new Map<string, string>();
  for (const entry of view.trash) {
    if (!deletes.has(entry.id)) continue;
    for (const member of [entry.node, ...entry.cascade]) {
      const node = view.nodes.get(member);
      if (node?.kind === "document" && node.trashed && !insideCommentFolder(view, node.parent))
        covered.set(member, entry.id);
    }
  }
  if (!covered.size) return;
  const chapters = createCommentChapters(db, readRoom);
  const ownership = await chapters.ownedBy(
    LIVE_TREE,
    listId as TreeListId,
    [...covered.keys()] as DocumentId[],
  );
  const byOwner = new Map<string, { deleteId: string; members: string[] }>();
  for (const [commentId, chapter] of ownership) {
    const ownerId = chapter.documentId;
    const deleteId = covered.get(ownerId);
    const node = view.nodes.get(commentId);
    if (!deleteId || node?.kind !== "document" || node.purged) continue;
    if (node.trashed && deleteCovering(view, commentId)?.id !== deleteId) continue;
    const group = byOwner.get(ownerId) ?? { deleteId, members: [] };
    group.members.push(commentId);
    byOwner.set(ownerId, group);
  }
  writer.transact(() => {
    for (const [node, { deleteId, members }] of byOwner)
      writer.author(LIVE, SYSTEM_ACTOR, {
        type: "delete",
        node,
        cascade: members,
        attachedTo: deleteId,
      });
  });
}
