import type { CommentListInput, WritingCommentThread } from "@meridian/contracts/comments";
import type { DocumentId } from "@meridian/contracts/runtime";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { parseCommentMarkdown } from "@meridian/markup/comments";
import type { CollabDomain } from "../collab/index.js";
import { hasSpaceRole } from "../projects/index.js";
import { createCommentChapters, isWritingComment, type VisibleDocument } from "../tree/index.js";
import { type CommentMarkLocation, commentMarkSpans } from "./anchors.js";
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

  const anchors = (scope: Scope, id: DocumentId, commentId?: string) =>
    collab.readMarkdownRoom(commentRoom(scope, id), async (room) =>
      commentMarkSpans(room, commentId),
    );

  function thread(
    scope: Scope,
    doc: VisibleDocument,
    parsed: CommentSource,
    parent?: DocumentId | null,
    markLocation?: CommentMarkLocation,
  ): WritingCommentThread {
    const metadata = writingCommentMetadata(doc.metadata);
    const { chapterLink: _chapterLink, ...rest } = parsed;
    return {
      ...rest,
      createdByViewer: !parsed.authorThreadId && metadata?.creatorUserId === scope.actor.userId,
      source: "writing",
      commentDocumentId: doc.id,
      ownerDocumentId: parent ?? null,
      path: doc.path,
      canDelete: canDelete(scope, doc.metadata),
      quote: markLocation ? markLocation.text : (parsed.quote ?? null),
      ...(markLocation
        ? { lineNumber: markLocation.lineNumber, lineText: markLocation.lineText }
        : {}),
    };
  }

  type StatusFilter = CommentListInput["status"];
  const matches = (status: StatusFilter, parsed: CommentSource) =>
    !status || status === "all" || parsed.status === status;

  async function loadComments(
    scope: Scope,
    docs: readonly VisibleDocument[],
    status?: StatusFilter,
  ) {
    const parsedList = await Promise.all(docs.map((doc) => markdown(scope, doc.id)));
    return docs.flatMap((doc, i) => {
      const parsed = parsedList[i];
      return matches(status, parsed) ? [{ doc, parsed }] : [];
    });
  }

  async function threads(scope: Scope, docs: readonly VisibleDocument[], status?: StatusFilter) {
    const matched = await loadComments(scope, docs, status);
    const chapters = await reader.chapters(
      scope.destination,
      matched.map(({ doc }) => doc),
    );
    const parentIds = [...new Set(chapters.values())];
    const parents = new Map<DocumentId, VisibleDocument | null>(
      await Promise.all(parentIds.map(async (id) => [id, await holder(scope, id)] as const)),
    );
    const anchorIds = [...parents.values()].flatMap((parent) => (parent ? [parent.id] : []));
    const onlyId = matched.length === 1 ? matched[0].doc.id : undefined;
    const marks = new Map<DocumentId, Map<string, CommentMarkLocation>>(
      await Promise.all(
        anchorIds.map(async (id) => [id, await anchors(scope, id, onlyId)] as const),
      ),
    );
    return matched.map(({ doc, parsed }) => {
      const ownerId = chapters.get(doc.id);
      const parent = ownerId ? parents.get(ownerId) : null;
      const markLocation = parent ? marks.get(parent.id)?.get(doc.id) : undefined;
      return thread(scope, doc, parsed, parent?.id, markLocation);
    });
  }

  async function detail(scope: Scope, doc: VisibleDocument): Promise<WritingCommentThread> {
    const [item] = await threads(scope, [doc]);
    return item;
  }

  async function listChapter(scope: Scope, owner: VisibleDocument, status?: StatusFilter) {
    const [marks, candidates] = await Promise.all([
      owner.storageUrl
        ? Promise.resolve(new Map<string, CommentMarkLocation>())
        : anchors(scope, owner.id),
      reader.files(scope.destination, scope.listId, [owner]),
    ]);
    const docs = (
      await Promise.all(
        candidates.map(async (doc) => ((await access.check(scope, doc.id, false)) ? doc : null)),
      )
    ).filter((doc) => doc !== null);
    const matched = await loadComments(scope, docs, status);
    const chapters = await reader.chapters(
      scope.destination,
      matched.map(({ doc }) => doc),
    );
    const items = matched.flatMap(({ doc, parsed }) =>
      chapters.get(doc.id) === owner.id
        ? [thread(scope, doc, parsed, owner.id, marks.get(doc.id))]
        : [],
    );

    return items.sort((a, b) => a.commentDocumentId.localeCompare(b.commentDocumentId));
  }

  async function listWriting(scope: Scope, owner?: VisibleDocument, status?: StatusFilter) {
    if (owner) return listChapter(scope, owner, status);
    const all = await reader.files(scope.destination, scope.listId);
    const docs = (
      await Promise.all(
        all.map(async (doc) => ((await access.check(scope, doc.id, false)) ? doc : null)),
      )
    ).filter((doc) => doc !== null);
    return threads(scope, docs, status);
  }

  function chaptersOf(scope: Scope, docs: readonly VisibleDocument[]) {
    return reader.chapters(scope.destination, docs);
  }

  return { locate, canDelete, detail, listWriting, chaptersOf };
}
