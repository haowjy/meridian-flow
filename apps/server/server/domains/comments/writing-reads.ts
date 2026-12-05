import type { CommentListInput, WritingCommentThread } from "@meridian/contracts/comments";
import type { DocumentId } from "@meridian/contracts/runtime";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { parseCommentMarkdown } from "@meridian/markup/comments";
import { documentLinkTargets } from "../../shared/document-link-meanings.js";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../collab/index.js";
import { hasSpaceRole } from "../projects/index.js";
import { createCommentChapters, isWritingComment, type VisibleDocument } from "../tree/index.js";
import { anchorSnapshot, snippet } from "./anchors.js";
import { commentRoom, type commentScope, denied, notFound, type Scope } from "./scope.js";

export function writingReads(deps: {
  db: Database;
  collab: CollabDomain;
  access: ReturnType<typeof commentScope>;
}) {
  const { access, collab } = deps;
  const reader = createCommentChapters(deps.db, collab.readMarkdownRoom);

  async function locate(
    scope: Scope,
    target: string,
    writing: boolean,
    write: boolean,
    path?: boolean,
  ) {
    const doc = await access.find(scope, target, path);
    if (!doc || writing !== isWritingComment(doc)) return notFound();
    if (!(await access.check(scope, doc.id, write))) return write ? denied() : notFound();
    return doc;
  }

  async function chapterOf(scope: Scope, doc: VisibleDocument) {
    return (await reader.chapters(scope.destination, [doc])).get(doc.id);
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
    return parseCommentMarkdown(read.value.content);
  }

  function canDelete(scope: Scope, metadata: unknown) {
    return (
      hasSpaceRole(scope.role, "edit") ||
      writingCommentMetadata(metadata)?.creatorUserId === scope.actor.userId
    );
  }

  type CommentSource = Awaited<ReturnType<typeof markdown>>;
  type AnchorCut = ReturnType<typeof anchorSnapshot>;

  const anchors = (scope: Scope, id: DocumentId) =>
    collab.readMarkdownRoom(commentRoom(scope, id), async (room) => anchorSnapshot(room));

  function thread(
    scope: Scope,
    doc: VisibleDocument,
    parsed: CommentSource,
    parent?: DocumentId | null,
    linked?: AnchorCut,
  ): WritingCommentThread {
    return {
      ...parsed,
      source: "writing",
      commentDocumentId: doc.id,
      ownerDocumentId: parent ?? null,
      path: doc.path,
      canDelete: canDelete(scope, doc.metadata),
      attachment: linked?.length ? "anchored" : "unlinked",
      quote: linked?.length
        ? snippet(linked)
        : (writingCommentMetadata(doc.metadata)?.originalPassage ?? null),
    };
  }

  const matches = (input: CommentListInput, parsed: CommentSource) =>
    !input.status || input.status === "all" || parsed.status === input.status;

  async function threads(scope: Scope, docs: readonly VisibleDocument[], input: CommentListInput) {
    const chapters = await reader.chapters(scope.destination, docs);
    const cuts = new Map<DocumentId, AnchorCut>();
    const items: WritingCommentThread[] = [];
    for (const doc of docs) {
      const parsed = await markdown(scope, doc.id);
      if (!matches(input, parsed)) continue;
      const chapter = chapters.get(doc.id);
      const parent = await holder(scope, chapter?.documentId ?? null);
      let cut = parent && cuts.get(parent.id);
      if (parent && chapter?.refs.size && !cut) {
        cut = await anchors(scope, parent.id);
        cuts.set(parent.id, cut);
      }
      items.push(
        thread(
          scope,
          doc,
          parsed,
          parent?.id,
          cut?.filter(({ link }) => link?.ref && chapter?.refs.has(link.ref)),
        ),
      );
    }
    return items;
  }

  async function detail(scope: Scope, doc: VisibleDocument): Promise<WritingCommentThread> {
    const [item] = await threads(scope, [doc], {});
    return item;
  }

  async function listChapter(scope: Scope, input: CommentListInput, owner: VisibleDocument) {
    const cut = owner.storageUrl ? [] : await anchors(scope, owner.id);
    const targets = await documentLinkTargets(
      currentDrizzleDb(deps.db),
      scope.destination,
      cut.map(({ link }) => link?.ref ?? null),
    );
    const linked = new Map<DocumentId, AnchorCut>();
    for (const run of cut) {
      const target = run.link?.ref && targets.get(run.link.ref);
      if (!target) continue;
      const runs = linked.get(target);
      if (runs) runs.push(run);
      else linked.set(target, [run]);
    }
    const items: WritingCommentThread[] = [];
    for (const [id, runs] of linked) {
      const doc = await access.find(scope, id);
      if (!doc || !isWritingComment(doc) || !(await access.check(scope, id, false))) continue;
      const parsed = await markdown(scope, id);
      if (matches(input, parsed)) items.push(thread(scope, doc, parsed, owner.id, runs));
    }

    const nearby = [];
    for (const doc of await reader.files(scope.destination, scope.listId, owner)) {
      if (!linked.has(doc.id) && (await access.check(scope, doc.id, false))) nearby.push(doc);
    }
    const names = await reader.aboutChapters(scope.destination, nearby);
    const fallback = nearby.filter(({ id }) => names.get(id) === owner.id);
    // Only an about: match needs an inbound lookup: a moved link beats its old about:.
    const elsewhere = await reader.inbound(scope.destination, fallback, owner.id);
    for (const doc of fallback) {
      if (elsewhere.has(doc.id)) continue;
      const parsed = await markdown(scope, doc.id);
      if (matches(input, parsed)) items.push(thread(scope, doc, parsed, owner.id));
    }

    return items.sort((a, b) => a.commentDocumentId.localeCompare(b.commentDocumentId));
  }

  async function listWriting(scope: Scope, input: CommentListInput, owner?: VisibleDocument) {
    if (owner) return listChapter(scope, input, owner);
    const docs = [];
    for (const doc of await reader.files(scope.destination, scope.listId)) {
      if (await access.check(scope, doc.id, false)) docs.push(doc);
    }
    return threads(scope, docs, input);
  }

  return { locate, chapterOf, holder, canDelete, detail, listWriting };
}
