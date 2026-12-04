import { classifyDocumentKind } from "@meridian/contracts/address";
import {
  deleteCovering,
  LIVE,
  SYSTEM_ACTOR,
  type TreeRecord,
  type TreeWriter,
} from "@meridian/project-tree";
import type { DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { commentOwnership, rememberCommentOwner } from "../comment-ownership.js";

export async function attachOwnedComments(
  tx: DrizzleDb,
  writer: TreeWriter,
  projectId: string,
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
      if (node?.kind === "document" && node.trashed) covered.set(member, entry.id);
    }
  }
  if (!covered.size) return;
  const owned = await commentOwnership(tx, { owners: [...covered.keys()], projectId });
  const byOwner = new Map<string, { deleteId: string; members: string[] }>();
  for (const { commentId, ownerId, durable } of owned) {
    const deleteId = covered.get(ownerId);
    const node = view.nodes.get(commentId);
    if (!deleteId || node?.kind !== "document" || node.purged) continue;
    if (node.trashed && deleteCovering(view, commentId)?.id !== deleteId) continue;
    const path = [node.name];
    for (let parent = view.nodes.get(node.parent); parent; parent = view.nodes.get(parent.parent))
      path.unshift(parent.name);
    if (classifyDocumentKind(path.join("/")) !== "comment") continue;
    const group = byOwner.get(ownerId) ?? { deleteId, members: [] };
    group.members.push(commentId);
    byOwner.set(ownerId, group);
    if (!durable) await rememberCommentOwner(tx, commentId, ownerId);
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
