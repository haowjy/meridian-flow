import type { LoroDocument } from "@meridian/agent-edit/integration";
import type { DocumentId, TreeEntryKind, TreeListId } from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { JsonValue } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { frontmatterProperties } from "@meridian/markup/frontmatter";
import { firstBodyParagraphLink } from "@meridian/markup/links";
import { documentLinkTargets } from "../../shared/document-link-meanings.js";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import type { TreeView } from "./tree-relations.js";
import { createTreeReader, type VisibleDocument } from "./tree-view.js";

/** The files whose chapter link (first link of the first body paragraph) names the document they are for. */
export type ChapterLinkKind = Extract<TreeEntryKind, "comment" | "note">;

export type ReadChapterLinkRoom = <T>(
  room: DocumentRoom,
  read: (doc: LoroDocument) => Promise<T>,
) => Promise<T>;

export type ChapterLinkSummary = {
  id: DocumentId;
  ownerId: DocumentId | null;
  properties: Record<string, JsonValue> | null;
};

export type ReadChapterLinkSummaries = (input: {
  kind: ChapterLinkKind;
  listId: TreeListId;
  view: TreeView;
  ownerIds?: readonly DocumentId[];
}) => Promise<{
  fresh: ChapterLinkSummary[];
  staleIds: DocumentId[];
}>;

/** Live `document_links` from visible `normal` documents to visible notes, in one view. */
export type ReadProseNoteLinks = (input: {
  listId: TreeListId;
  view: TreeView;
}) => Promise<Array<{ documentId: DocumentId; noteId: DocumentId }>>;

export type ChapterLinkReaderDeps = {
  readRoom: ReadChapterLinkRoom;
  summaries: ReadChapterLinkSummaries;
};

export function isWritingComment(doc: VisibleDocument) {
  return doc.fileType === "markdown" && doc.kindInTree === "comment";
}

/**
 * Which documents a file of this kind can be for. Comment callers check their owners themselves
 * (a comment may sit on a note); a note is for a visible `normal` document only.
 */
const ownerAccepted: Record<ChapterLinkKind, (doc: VisibleDocument) => boolean> = {
  comment: (doc) => !isWritingComment(doc),
  note: (doc) => doc.kindInTree === "normal",
};

function roomFor(view: TreeView, documentId: DocumentId): DocumentRoom {
  return view.kind === "draft"
    ? { kind: "fork", draftId: view.draftId, documentId }
    : { kind: "live", documentId };
}

export function createChapterLinks(
  db: Database,
  deps: ChapterLinkReaderDeps,
  kind: ChapterLinkKind,
) {
  const tree = createTreeReader(db);

  async function acceptedOwners(view: TreeView, ownerIds: Iterable<DocumentId>) {
    const ids = [...new Set(ownerIds)];
    const found = ids.length ? await tree.findByIds(view, ids) : new Map();
    return new Set([...found.values()].filter(ownerAccepted[kind]).map((doc) => doc.id));
  }

  async function summaries(
    view: TreeView,
    listId: TreeListId,
    options?: { ownerIds?: readonly DocumentId[]; includeProperties?: boolean },
  ): Promise<ChapterLinkSummary[]> {
    const ownerIds = options?.ownerIds;
    if (ownerIds && !ownerIds.length) return [];
    const includeProperties = options?.includeProperties ?? false;
    const { fresh, staleIds } = await deps.summaries({ kind, listId, view, ownerIds });

    const fromRooms = await Promise.all(
      staleIds.map((id) =>
        deps.readRoom(roomFor(view, id), async (room) => {
          const nodes = room.project().map(({ node }) => node);
          const link = firstBodyParagraphLink(nodes);
          return {
            id,
            ref: link?.attrs.ref ?? null,
            properties: includeProperties ? frontmatterProperties(nodes[0]) : null,
          };
        }),
      ),
    );
    const refs = fromRooms.flatMap(({ ref }) => (ref ? [ref] : []));
    const targets = refs.length
      ? await documentLinkTargets(currentDrizzleDb(db), view, refs)
      : new Map<string, DocumentId>();
    const ownerSet = ownerIds ? new Set(ownerIds) : null;
    const stale: ChapterLinkSummary[] = [];
    for (const { id, ref, properties } of fromRooms) {
      const ownerId = (ref ? targets.get(ref) : undefined) ?? null;
      if (ownerSet && (!ownerId || !ownerSet.has(ownerId))) continue;
      stale.push({ id, ownerId, properties });
    }
    const all = [...fresh, ...stale].sort((a, b) => a.id.localeCompare(b.id));
    if (kind === "comment") return all;
    const accepted = await acceptedOwners(
      view,
      all.flatMap(({ ownerId }) => (ownerId ? [ownerId] : [])),
    );
    return all.flatMap((item) => {
      if (!item.ownerId || accepted.has(item.ownerId)) return [item];
      return ownerSet ? [] : [{ ...item, ownerId: null }];
    });
  }

  async function ownerOf(view: TreeView, id: DocumentId): Promise<DocumentId | null> {
    const ref = await deps.readRoom(roomFor(view, id), async (room) => {
      const link = firstBodyParagraphLink(room.project().map(({ node }) => node));
      return link?.attrs.ref ?? null;
    });
    if (!ref) return null;
    const targets = await documentLinkTargets(currentDrizzleDb(db), view, [ref]);
    const ownerId = targets.get(ref) ?? null;
    if (!ownerId || kind === "comment") return ownerId;
    return (await acceptedOwners(view, [ownerId])).has(ownerId) ? ownerId : null;
  }

  async function ownedBy(
    view: TreeView,
    listId: TreeListId,
    ownerIds: readonly DocumentId[],
  ): Promise<Map<DocumentId, DocumentId>> {
    const result = new Map<DocumentId, DocumentId>();
    const validOwnerIds = [...(await acceptedOwners(view, ownerIds))];
    if (!validOwnerIds.length) return result;
    const matched = await summaries(view, listId, { ownerIds: validOwnerIds });
    for (const item of matched) {
      if (item.ownerId) result.set(item.id, item.ownerId);
    }
    return result;
  }

  return { summaries, ownerOf, ownedBy };
}
