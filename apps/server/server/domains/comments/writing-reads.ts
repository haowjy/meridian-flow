import { classifyDocumentKind } from "@meridian/contracts/address";
import type {
  CommentAttachment,
  CommentListInput,
  WritingCommentThread,
} from "@meridian/contracts/comments";
import type { DocumentId } from "@meridian/contracts/runtime";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { documentComments } from "@meridian/database/schema";
import { parseCommentMarkdown } from "@meridian/markup/comments";
import { and, eq, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../collab/index.js";
import { hasSpaceRole } from "../projects/index.js";
import {
  commentFolderNameSql,
  type VisibleDocument,
  visibleDocuments,
  visibleFoldersSql,
  writingCommentOwner,
} from "../tree/index.js";
import { type AnchorSnapshot, anchorSnapshot, snippet } from "./anchors.js";
import { receiptAt } from "./delete-receipt.js";
import { commentRoom, type commentScope, denied, notFound, type Scope } from "./scope.js";

export function isWritingComment(doc: VisibleDocument) {
  return doc.fileType === "markdown" && classifyDocumentKind(doc.path) === "comment";
}

export function writingReads(deps: {
  db: Database;
  collab: CollabDomain;
  access: ReturnType<typeof commentScope>;
}) {
  const { access, collab, db } = deps;
  const tx = () => currentDrizzleDb(db);

  async function locate(
    scope: Scope,
    target: string,
    writing: boolean,
    write: boolean,
    path?: boolean,
  ) {
    const doc = await access.find(scope, target, path);
    if (!doc || (writing && !isWritingComment(doc)) || (!writing && isWritingComment(doc)))
      return notFound();
    if (!(await access.check(scope, doc.id, write))) return write ? denied() : notFound();
    return doc;
  }

  async function indexedOwner(id: DocumentId) {
    const [row] = await tx()
      .select({ owner: documentComments.ownerDocumentId })
      .from(documentComments)
      .where(eq(documentComments.documentId, id));
    return row?.owner ?? null;
  }

  async function ownerOf(doc: VisibleDocument) {
    return (
      (writingCommentMetadata(doc.metadata)?.ownerDocumentId as DocumentId | undefined) ??
      (await indexedOwner(doc.id))
    );
  }

  async function holder(scope: Scope, id: DocumentId | null, writing = false) {
    const doc = id && (await access.find(scope, id));
    return doc && !doc.storageUrl && (await access.check(scope, doc.id, writing)) ? doc : null;
  }

  async function markdown(scope: Scope, id: DocumentId) {
    const version = scope.destination;
    const read = await collab.readEffectiveMarkdown(
      version.kind === "draft"
        ? { destination: "draft", draft: version.draftId, documentId: id }
        : { destination: "live", documentId: id },
    );

    if (!read.ok) throw new Error(`Could not read comment ${id}: ${read.error.code}`);
    return read.value.content;
  }

  function canDelete(scope: Scope, metadata: unknown) {
    return (
      hasSpaceRole(scope.role, "edit") ||
      writingCommentMetadata(metadata)?.creatorUserId === scope.actor.userId
    );
  }

  function thread(
    scope: Scope,
    doc: VisibleDocument,
    ownerDocumentId: DocumentId | null,
    parsed: ReturnType<typeof parseCommentMarkdown>,
    parent?: AnchorSnapshot,
  ): WritingCommentThread {
    return {
      ...parsed,
      ...attachment(doc, scope, parent),
      source: "writing",
      commentDocumentId: doc.id,
      ownerDocumentId,
      path: doc.path,
      canDelete: canDelete(scope, doc.metadata),
    };
  }

  function attachment(doc: VisibleDocument, scope: Scope, parent?: AnchorSnapshot) {
    const linked = parent?.links.get(doc.id) ?? [];
    if (linked.length) return { attachment: "anchored" as const, passage: snippet(linked) };
    const metadata = writingCommentMetadata(doc.metadata);
    const original = metadata?.originalPassage;
    const mode: CommentAttachment =
      receiptAt(doc.metadata, scope) || original === undefined
        ? "unanchored"
        : !original
          ? "doc-level"
          : parent?.text.includes(original)
            ? "unanchored"
            : "passage-deleted";
    return { attachment: mode, passage: null };
  }

  async function detail(scope: Scope, doc: VisibleDocument): Promise<WritingCommentThread> {
    const [parsed, ownerId] = await Promise.all([
      markdown(scope, doc.id).then(parseCommentMarkdown),
      ownerOf(doc),
    ]);
    const owner = await holder(scope, ownerId);
    return owner
      ? await collab.readMarkdownRoom(commentRoom(scope, owner.id), async (parent) =>
          thread(scope, doc, ownerId, parsed, anchorSnapshot(parent)),
        )
      : thread(scope, doc, ownerId, parsed);
  }

  async function candidates(scope: Scope, owner?: DocumentId) {
    const visible = visibleDocuments(scope.destination);
    const folders = visibleFoldersSql(scope.destination);
    const binding = sql`coalesce(${writingCommentOwner(visible.metadata)}, ${documentComments.ownerDocumentId}::text)`;
    const listId = scope.listId;
    return tx()
      .select({ id: visible.id, indexedOwner: documentComments.ownerDocumentId })
      .from(visible)
      .leftJoin(documentComments, eq(documentComments.documentId, visible.id))
      .where(
        and(
          eq(visible.listId, scope.listId),
          eq(visible.fileType, "markdown"),
          sql`${visible.folderId} IN (
            WITH RECURSIVE comment_folders AS (
              SELECT f.id FROM ${folders} f
              WHERE f.list_id = ${listId} AND ${commentFolderNameSql(sql`f.name`)}
              UNION
              SELECT child.id FROM comment_folders parent CROSS JOIN LATERAL (
                SELECT f.id FROM ${folders} f
                WHERE f.list_id = ${listId} AND f.parent_id = parent.id OFFSET 0
              ) child
            )
            SELECT id FROM comment_folders
          )`,
          owner ? eq(binding, owner) : undefined,
        ),
      )
      .orderBy(visible.id);
  }

  async function listWriting(scope: Scope, input: CommentListInput, owner?: VisibleDocument) {
    type Readable = {
      doc: VisibleDocument;
      ownerId: DocumentId | null;
      parsed: ReturnType<typeof parseCommentMarkdown>;
    };
    const groups = new Map<DocumentId | null, Readable[]>();
    const rows = await candidates(scope, owner?.id);
    // Bound fan-out per request. Open a holder room only once, however many threads it has.
    for (const row of rows) {
      const doc = await access.find(scope, row.id);
      if (!doc || !isWritingComment(doc) || !(await access.check(scope, doc.id, false))) continue;
      const parsed = parseCommentMarkdown(await markdown(scope, doc.id));
      if (input.status && input.status !== "all" && parsed.status !== input.status) continue;
      const ownerId =
        (writingCommentMetadata(doc.metadata)?.ownerDocumentId as DocumentId | undefined) ??
        row.indexedOwner ??
        null;
      const group = groups.get(ownerId) ?? [];
      group.push({ doc, ownerId, parsed });
      groups.set(ownerId, group);
    }
    const items: WritingCommentThread[] = [];
    for (const [ownerId, group] of groups) {
      const parent = owner ?? (await holder(scope, ownerId));
      const map = (cut?: AnchorSnapshot) =>
        group.map(({ doc, ownerId, parsed }) => thread(scope, doc, ownerId, parsed, cut));
      items.push(
        ...(parent && !parent.storageUrl
          ? await collab.readMarkdownRoom(commentRoom(scope, parent.id), async (cut) =>
              map(anchorSnapshot(cut)),
            )
          : map()),
      );
    }
    return items;
  }

  return { locate, indexedOwner, ownerOf, holder, canDelete, detail, listWriting };
}
