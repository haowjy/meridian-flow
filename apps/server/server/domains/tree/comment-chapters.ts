import type { LoroDocument } from "@meridian/agent-edit/integration";
import type { DocumentId, TreeListId } from "@meridian/contracts";
import { COMMENT_FOLDER, classifyDocumentKind } from "@meridian/contracts/address";
import { type DocumentRoom, readSegment } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import {
  documentBlockRooms,
  documentForks,
  documentLinks,
  documents,
  linkAheadRefs,
} from "@meridian/database/schema";
import { parseCommentMarkdown } from "@meridian/markup/comments";
import { walkLinkOccurrences } from "@meridian/markup/links";
import { and, eq, exists, inArray, isNull, or, sql } from "drizzle-orm";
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

type CommentChapter = { documentId: DocumentId; refs: ReadonlySet<string> };

export function createCommentChapters(db: Database, readRoom: ReadCommentRoom) {
  const tree = createTreeReader(db);

  async function files(view: TreeView, listId: TreeListId, owner?: VisibleDocument) {
    const visible = visibleDocuments(view);
    const folders = visibleFoldersSql(view);
    const parents = owner
      ? sql`AND (f.parent_id IS NULL OR f.parent_id IN (
          WITH RECURSIVE ancestors AS (
            SELECT parent.id, parent.parent_id FROM ${folders} parent WHERE parent.id = ${owner.folderId}
            UNION ALL
            SELECT parent.id, parent.parent_id FROM ancestors child CROSS JOIN LATERAL (
              SELECT p.id, p.parent_id FROM ${folders} p WHERE p.id = child.parent_id OFFSET 0
            ) parent
          ) SELECT id FROM ancestors
        ))`
      : sql``;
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
    const comments: VisibleDocument[] = [];
    for (const { id } of rows) {
      const found = await tree.findById(view, id);
      if (found.kind === "found" && isWritingComment(found.document)) comments.push(found.document);
    }
    return comments;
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

  async function inbound(
    view: TreeView,
    comments: readonly VisibleDocument[],
    except?: DocumentId,
  ) {
    const result = new Map<DocumentId, CommentChapter>();
    if (!comments.length) return result;
    const ids = comments.map(({ id }) => id);
    const wanted = new Set(ids);
    const visible = visibleDocuments(view);
    const tx = currentDrizzleDb(db);
    // The index narrows the search; the effective room decides. A fork or a Live room
    // ahead of its certified cut can add or remove an inbound link.
    const candidates = await tx
      .select({ id: visible.id })
      .from(visible)
      .innerJoin(documents, eq(documents.id, visible.id))
      .leftJoin(documentBlockRooms, eq(documentBlockRooms.documentId, visible.id))
      .where(
        and(
          eq(visible.listId, comments[0].listId),
          except ? sql`${visible.id} <> ${except}` : undefined,
          eq(visible.fileType, "markdown"),
          or(
            isNull(documentBlockRooms.roomId),
            sql`${documentBlockRooms.cutContentSeq} <> ${documents.contentSeq}`,
            sql`${documentBlockRooms.cutLocationVersion} <> ${visible.locationVersion}`,
            exists(
              tx
                .select({ id: documentLinks.sourceDocumentId })
                .from(documentLinks)
                .leftJoin(linkAheadRefs, eq(documentLinks.aheadId, linkAheadRefs.aheadId))
                .where(
                  and(
                    eq(documentLinks.sourceDocumentId, visible.id),
                    or(
                      inArray(documentLinks.targetDocumentId, ids),
                      inArray(linkAheadRefs.settledDocumentId, ids),
                      view.kind === "draft"
                        ? inArray(sql`${linkAheadRefs.draftBindings}->>${view.draftId}`, ids)
                        : undefined,
                    ),
                    sql`${documentLinks.linkKey} NOT LIKE 'asset:%'`,
                  ),
                ),
            ),
            view.kind === "draft"
              ? exists(
                  tx
                    .select({ id: documentForks.documentId })
                    .from(documentForks)
                    .where(
                      and(
                        eq(documentForks.documentId, visible.id),
                        eq(documentForks.draftId, view.draftId),
                      ),
                    ),
                )
              : undefined,
          ),
        ),
      )
      .orderBy(visible.id);
    for (const { id } of candidates) {
      const source = await tree.findById(view, id);
      if (source.kind !== "found" || isWritingComment(source.document)) continue;
      await read(view, id, async (doc) => {
        const refs = walkLinkOccurrences(doc.project().map(({ node }) => node)).flatMap(
          ({ kind, attrs }) => (kind === "link" ? [attrs.ref] : []),
        );
        const targets = await documentLinkTargets(tx, view, refs);
        const links = new Map<DocumentId, Set<string>>();
        for (const [ref, target] of targets) {
          if (!wanted.has(target)) continue;
          const refs = links.get(target) ?? new Set<string>();
          refs.add(ref);
          links.set(target, refs);
        }
        for (const [target, refs] of links) {
          wanted.delete(target);
          result.set(target, { documentId: id, refs });
        }
      });
      if (!wanted.size) return result;
    }
    return result;
  }

  async function aboutChapters(view: TreeView, comments: readonly VisibleDocument[]) {
    const addresses = [];
    for (const comment of comments) {
      const about = await read(view, comment.id, async (doc) => {
        const head = doc.project()[0]?.node;
        return head?.type.name === "frontmatter"
          ? parseCommentMarkdown(`---\n${head.textContent}\n---\n`).about
          : undefined;
      });
      if (!about) continue;
      const segments = comment.path.split("/");
      const folder = segments.findLastIndex(
        (segment) => readSegment(segment).name === COMMENT_FOLDER,
      );
      addresses.push({
        id: comment.id,
        listId: comment.listId,
        path: [...segments.slice(0, folder), about].join("/"),
      });
    }
    const result = new Map<DocumentId, DocumentId>();
    if (!addresses.length) return result;
    const owners = await tree.resolveDocumentAddresses(view, addresses);
    for (const [i, owner] of owners.entries())
      if (
        owner.kind === "found" &&
        owner.node.kind === "document" &&
        !isWritingComment(owner.node.document)
      )
        result.set(addresses[i].id, owner.node.document.id);
    return result;
  }

  async function chapters(view: TreeView, comments: readonly VisibleDocument[]) {
    const result = await inbound(view, comments);
    const unlinked = comments.filter(({ id }) => !result.has(id));
    for (const [id, documentId] of await aboutChapters(view, unlinked))
      result.set(id, { documentId, refs: new Set() });
    return result;
  }

  return { files, inbound, aboutChapters, chapters };
}
