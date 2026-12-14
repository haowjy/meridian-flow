import type { CommentListInput, WritingCommentThread } from "@meridian/contracts/comments";
import type { DocumentId } from "@meridian/contracts/runtime";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { commentFrontmatter, parseCommentMarkdown } from "@meridian/markup/comments";
import type { CollabDomain } from "../collab/index.js";
import { hasSpaceRole } from "../projects/index.js";
import {
  createChapterLinks,
  isWritingComment,
  type TreeReader,
  type VisibleDocument,
} from "../tree/index.js";
import { type CommentMarkLocation, commentMarkSpans } from "./anchors.js";
import { commentRoom, type commentScope, denied, notFound, type Scope } from "./scope.js";

export function writingReads(deps: {
  db: Database;
  tree: TreeReader;
  collab: CollabDomain;
  access: ReturnType<typeof commentScope>;
}) {
  const { access, collab, tree } = deps;
  const reader = createChapterLinks(
    deps.db,
    {
      readRoom: collab.readMarkdownRoom,
      summaries: collab.readChapterLinkSummaries,
    },
    "comment",
  );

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
    return {
      ...parsed,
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
  const matchesStatus = (status: StatusFilter, commentStatus: CommentSource["status"]) =>
    !status || status === "all" || commentStatus === status;

  async function detail(scope: Scope, doc: VisibleDocument): Promise<WritingCommentThread> {
    const [parsed, ownerId] = await Promise.all([
      markdown(scope, doc.id),
      reader.ownerOf(scope.destination, doc.id),
    ]);
    let parentId: DocumentId | null = null;
    let markLocation: CommentMarkLocation | undefined;
    if (ownerId) {
      const [parentDoc, allowed] = await Promise.all([
        access.find(scope, ownerId),
        access.check(scope, ownerId, false),
      ]);
      if (parentDoc && allowed && !isWritingComment(parentDoc) && !parentDoc.storageUrl) {
        parentId = parentDoc.id;
        markLocation = (await anchors(scope, parentDoc.id, doc.id)).get(doc.id);
      }
    }
    return thread(scope, doc, parsed, parentId, markLocation);
  }

  async function listWriting(scope: Scope, owner?: VisibleDocument, status?: StatusFilter) {
    const candidates = await reader.summaries(scope.destination, scope.listId, {
      ownerIds: owner ? [owner.id] : undefined,
      includeProperties: true,
    });
    const matched = candidates.filter((item) =>
      matchesStatus(status, commentFrontmatter(item.properties).status),
    );
    if (!matched.length) return [];

    const commentIds = matched.map((item) => item.id);
    const parentIds = owner
      ? []
      : [...new Set(matched.flatMap((item) => (item.ownerId ? [item.ownerId] : [])))];
    const allIds = [...commentIds, ...parentIds];
    const [allowed, docsById] = await Promise.all([
      access.readable(scope, allIds),
      tree.findByIds(scope.destination, allIds),
    ]);

    const visible = matched.flatMap((item) => {
      const doc = allowed.has(item.id) ? docsById.get(item.id) : undefined;
      return doc ? [{ item, doc }] : [];
    });
    if (!visible.length) return [];

    const validParents = new Set<DocumentId>();
    if (!owner) {
      for (const id of parentIds) {
        const doc = allowed.has(id) ? docsById.get(id) : undefined;
        if (doc && doc.listId === scope.listId && !isWritingComment(doc) && !doc.storageUrl) {
          validParents.add(id);
        }
      }
    }
    const anchorIds = owner ? (owner.storageUrl ? [] : [owner.id]) : [...validParents];
    const onlyId = visible.length === 1 ? visible[0].doc.id : undefined;

    const [parsedList, marksList] = await Promise.all([
      Promise.all(visible.map(({ doc }) => markdown(scope, doc.id))),
      Promise.all(anchorIds.map(async (id) => [id, await anchors(scope, id, onlyId)] as const)),
    ]);
    const marks = new Map(marksList);

    const items = visible.map(({ item, doc }, i) => {
      const parsed = parsedList[i];
      const parentId = owner
        ? owner.id
        : item.ownerId && validParents.has(item.ownerId)
          ? item.ownerId
          : null;
      const markLocation = parentId ? marks.get(parentId)?.get(doc.id) : undefined;
      return thread(scope, doc, parsed, parentId, markLocation);
    });
    return items.sort((a, b) => a.commentDocumentId.localeCompare(b.commentDocumentId));
  }

  return { locate, canDelete, detail, listWriting };
}
