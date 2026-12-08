import type { LoroDocument } from "@meridian/agent-edit/integration";
import type { DocumentId, TreeListId } from "@meridian/contracts";
import { classifyDocumentKind } from "@meridian/contracts/address";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { JsonValue } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import { firstBodyParagraphLink } from "@meridian/markup/links";
import { documentLinkTargets } from "../../shared/document-link-meanings.js";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import type { TreeView } from "./tree-relations.js";
import { createTreeReader, type VisibleDocument } from "./tree-view.js";

export type ReadCommentRoom = <T>(
  room: DocumentRoom,
  read: (doc: LoroDocument) => Promise<T>,
) => Promise<T>;

export type CommentSummary = {
  id: DocumentId;
  ownerId: DocumentId | null;
  properties: Record<string, JsonValue> | null;
};

export type ReadCommentSummaries = (input: {
  listId: TreeListId;
  view: TreeView;
  ownerIds?: readonly DocumentId[];
}) => Promise<{
  fresh: CommentSummary[];
  staleIds: DocumentId[];
}>;

export type CommentChapterReaderDeps = {
  readRoom: ReadCommentRoom;
  summaries: ReadCommentSummaries;
};

export function isWritingComment(doc: VisibleDocument) {
  return doc.fileType === "markdown" && classifyDocumentKind(doc.path) === "comment";
}

function commentRoomFor(view: TreeView, documentId: DocumentId): DocumentRoom {
  return view.kind === "draft"
    ? { kind: "fork", draftId: view.draftId, documentId }
    : { kind: "live", documentId };
}

function readBlock0Properties(
  nodes: readonly ReturnType<LoroDocument["project"]>[number]["node"][],
): Record<string, JsonValue> | null {
  const first = nodes[0];
  if (first?.type.name !== "frontmatter") return null;
  const frontmatter = readFrontmatter(first.textContent);
  return frontmatter.readable ? frontmatter.properties : null;
}

export function createCommentChapters(db: Database, deps: CommentChapterReaderDeps) {
  const tree = createTreeReader(db);

  async function summaries(
    view: TreeView,
    listId: TreeListId,
    options?: { ownerIds?: readonly DocumentId[]; includeProperties?: boolean },
  ): Promise<CommentSummary[]> {
    const ownerIds = options?.ownerIds;
    if (ownerIds && !ownerIds.length) return [];
    const includeProperties = options?.includeProperties ?? false;
    const { fresh, staleIds } = await deps.summaries({ listId, view, ownerIds });
    if (!staleIds.length) return fresh;

    const fromRooms = await Promise.all(
      staleIds.map((id) =>
        deps.readRoom(commentRoomFor(view, id), async (room) => {
          const nodes = room.project().map(({ node }) => node);
          const link = firstBodyParagraphLink(nodes);
          return {
            id,
            ref: link?.attrs.ref ?? null,
            properties: includeProperties ? readBlock0Properties(nodes) : null,
          };
        }),
      ),
    );
    const refs = fromRooms.flatMap(({ ref }) => (ref ? [ref] : []));
    const targets = refs.length
      ? await documentLinkTargets(currentDrizzleDb(db), view, refs)
      : new Map<string, DocumentId>();
    const ownerSet = ownerIds ? new Set(ownerIds) : null;
    const stale: CommentSummary[] = [];
    for (const { id, ref, properties } of fromRooms) {
      const ownerId = (ref ? targets.get(ref) : undefined) ?? null;
      if (ownerSet && (!ownerId || !ownerSet.has(ownerId))) continue;
      stale.push({ id, ownerId, properties });
    }
    return [...fresh, ...stale].sort((a, b) => a.id.localeCompare(b.id));
  }

  async function ownerOf(view: TreeView, commentId: DocumentId): Promise<DocumentId | null> {
    const ref = await deps.readRoom(commentRoomFor(view, commentId), async (room) => {
      const link = firstBodyParagraphLink(room.project().map(({ node }) => node));
      return link?.attrs.ref ?? null;
    });
    if (!ref) return null;
    const targets = await documentLinkTargets(currentDrizzleDb(db), view, [ref]);
    return targets.get(ref) ?? null;
  }

  async function ownedBy(
    view: TreeView,
    listId: TreeListId,
    ownerIds: readonly DocumentId[],
  ): Promise<Map<DocumentId, DocumentId>> {
    const result = new Map<DocumentId, DocumentId>();
    if (!ownerIds.length) return result;
    const foundOwners = await tree.findByIds(view, ownerIds);
    const validOwnerIds: DocumentId[] = [];
    for (const doc of foundOwners.values()) {
      if (!isWritingComment(doc)) validOwnerIds.push(doc.id);
    }
    if (!validOwnerIds.length) return result;
    const matched = await summaries(view, listId, {
      ownerIds: validOwnerIds,
      includeProperties: false,
    });
    for (const item of matched) {
      if (item.ownerId) result.set(item.id, item.ownerId);
    }
    return result;
  }

  return { summaries, ownerOf, ownedBy };
}
