import { classifyDocumentKind } from "@meridian/contracts/address";
import type {
  CommentAttachment,
  CommentListInput,
  WritingCommentItem,
  WritingCommentThread,
} from "@meridian/contracts/comments";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { documentComments } from "@meridian/database/schema";
import { parseCommentMarkdown } from "@meridian/markup/comments";
import { and, eq, or, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../collab/index.js";
import { hasSpaceRole } from "../projects/index.js";
import { type VisibleDocument, visibleDocuments, visibleFolders } from "../tree/index.js";
import { type AnchorSnapshot, anchorSnapshot, snippet } from "./anchors.js";
import { receiptAt } from "./delete-receipt.js";
import { type commentScope, denied, notFound, type Scope } from "./scope.js";

export function isWritingComment(doc: VisibleDocument) {
  return doc.fileType === "markdown" && classifyDocumentKind(doc.path) === "comment";
}

function room(scope: Scope, documentId: DocumentId): DocumentRoom {
  return scope.destination.kind === "draft"
    ? { kind: "fork", draftId: scope.destination.draftId, documentId }
    : { kind: "live", documentId };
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

  function item(
    scope: Scope,
    doc: VisibleDocument,
    ownerDocumentId: DocumentId | null,
    parsed: Pick<WritingCommentItem, "status" | "author" | "tags" | "preview" | "replyCount">,
    attachment: CommentAttachment,
  ): WritingCommentItem {
    const { status, author, tags, preview, replyCount } = parsed;
    return {
      source: "writing",
      commentDocumentId: doc.id,
      ownerDocumentId,
      path: doc.path,
      status,
      author,
      tags,
      preview,
      replyCount,
      attachment,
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
    const linked = owner
      ? await collab.readMarkdownRoom(room(scope, owner.id), async (parent) =>
          attachment(doc, scope, anchorSnapshot(parent)),
        )
      : attachment(doc, scope);
    return {
      ...item(scope, doc, ownerId, parsed, linked.attachment),
      created: parsed.created,
      about: parsed.about,
      body: parsed.body,
      replies: parsed.replies,
      passage: linked.passage,
    };
  }

  async function candidates(scope: Scope, owner?: DocumentId) {
    const visible = visibleDocuments(scope.destination);
    const folders = visibleFolders(scope.destination);
    const binding = sql`coalesce(${visible.metadata}->'writingComment'->>'ownerDocumentId', ${documentComments.ownerDocumentId}::text)`;
    return tx()
      .select({ id: visible.id, index: documentComments })
      .from(visible)
      .leftJoin(folders, eq(visible.folderId, folders.id))
      .leftJoin(documentComments, eq(documentComments.documentId, visible.id))
      .where(
        and(
          eq(visible.listId, scope.listId),
          eq(visible.fileType, "markdown"),
          or(eq(folders.name, ".comments"), sql`${documentComments.documentId} is not null`),
          owner ? eq(binding, owner) : undefined,
        ),
      )
      .orderBy(visible.id);
  }

  async function listWriting(scope: Scope, input: CommentListInput, owner?: VisibleDocument) {
    type Candidate = Awaited<ReturnType<typeof candidates>>[number];
    type Readable = {
      doc: VisibleDocument;
      ownerId: DocumentId | null;
      parsed: NonNullable<Candidate["index"]> | ReturnType<typeof parseCommentMarkdown>;
    };
    const groups = new Map<DocumentId | null, Readable[]>();
    const rows = await candidates(scope, owner?.id);
    // Bound fan-out per request. Open a holder room only once, however many threads it has.
    for (const row of rows) {
      const doc = await access.find(scope, row.id);
      if (!doc || !isWritingComment(doc) || !(await access.check(scope, doc.id, false))) continue;
      const parsed =
        (scope.destination.kind === "live" ? row.index : null) ??
        parseCommentMarkdown(await markdown(scope, doc.id));
      if (input.status && input.status !== "all" && parsed.status !== input.status) continue;
      const ownerId =
        (writingCommentMetadata(doc.metadata)?.ownerDocumentId as DocumentId | undefined) ??
        row.index?.ownerDocumentId ??
        null;
      const group = groups.get(ownerId) ?? [];
      group.push({ doc, ownerId, parsed });
      groups.set(ownerId, group);
    }
    const items: WritingCommentItem[] = [];
    for (const [ownerId, group] of groups) {
      const parent = owner ?? (await holder(scope, ownerId));
      const map = (cut?: AnchorSnapshot) =>
        group.map(({ doc, ownerId, parsed }) =>
          item(scope, doc, ownerId, parsed, attachment(doc, scope, cut).attachment),
        );
      items.push(
        ...(parent && !parent.storageUrl
          ? await collab.readMarkdownRoom(room(scope, parent.id), async (cut) =>
              map(anchorSnapshot(cut)),
            )
          : map()),
      );
    }
    return items;
  }

  return { locate, indexedOwner, ownerOf, holder, canDelete, detail, listWriting };
}
