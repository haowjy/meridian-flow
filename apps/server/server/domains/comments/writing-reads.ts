import type { CommentListInput, WritingCommentThread } from "@meridian/contracts/comments";
import type { DocumentId } from "@meridian/contracts/runtime";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { parseCommentMarkdown } from "@meridian/markup/comments";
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

  async function threads(
    scope: Scope,
    docs: readonly VisibleDocument[],
    input: CommentListInput,
    owner?: VisibleDocument,
  ) {
    const chapters = await reader.chapters(scope.destination, docs);
    const cuts = new Map<DocumentId, ReturnType<typeof anchorSnapshot>>();
    const items: WritingCommentThread[] = [];
    for (const doc of docs) {
      const chapter = chapters.get(doc.id);
      if (owner && chapter?.documentId !== owner.id) continue;
      const parsed = await markdown(scope, doc.id);
      if (input.status && input.status !== "all" && parsed.status !== input.status) continue;
      const parent = owner ?? (await holder(scope, chapter?.documentId ?? null));
      let cut = parent && cuts.get(parent.id);
      if (parent && chapter?.refs.size && !cut) {
        cut = await collab.readMarkdownRoom(commentRoom(scope, parent.id), async (room) =>
          anchorSnapshot(room),
        );
        cuts.set(parent.id, cut);
      }
      const linked = cut?.filter(({ link }) => link?.ref && chapter?.refs.has(link.ref));
      items.push({
        ...parsed,
        source: "writing",
        commentDocumentId: doc.id,
        ownerDocumentId: parent?.id ?? null,
        path: doc.path,
        canDelete: canDelete(scope, doc.metadata),
        attachment: linked?.length ? "anchored" : "unlinked",
        quote: linked?.length
          ? snippet(linked)
          : (writingCommentMetadata(doc.metadata)?.originalPassage ?? null),
      });
    }
    return items;
  }

  async function detail(scope: Scope, doc: VisibleDocument): Promise<WritingCommentThread> {
    const [item] = await threads(scope, [doc], {});
    return item;
  }

  async function listWriting(scope: Scope, input: CommentListInput, owner?: VisibleDocument) {
    const docs = [];
    for (const doc of await reader.files(scope.destination, scope.listId)) {
      if (await access.check(scope, doc.id, false)) docs.push(doc);
    }
    return threads(scope, docs, input, owner);
  }

  return { locate, chapterOf, holder, canDelete, detail, listWriting };
}
