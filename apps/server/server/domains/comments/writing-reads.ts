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
    const metadata = writingCommentMetadata(doc.metadata);
    return {
      ...parsed,
      createdByViewer: !parsed.authorThreadId && metadata?.creatorUserId === scope.actor.userId,
      source: "writing",
      commentDocumentId: doc.id,
      ownerDocumentId: parent ?? null,
      path: doc.path,
      canDelete: canDelete(scope, doc.metadata),
      attachment: linked?.length ? "anchored" : "unlinked",
      quote: linked?.length ? snippet(linked) : (metadata?.originalPassage ?? null),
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
    const matched = docs.flatMap((doc, i) => {
      const parsed = parsedList[i];
      return matches(status, parsed) ? [{ doc, parsed }] : [];
    });
    const abouts = new Map<DocumentId, string | undefined>(
      matched.map(({ doc, parsed }) => [doc.id, parsed.about]),
    );
    return { matched, abouts };
  }

  async function threads(scope: Scope, docs: readonly VisibleDocument[], status?: StatusFilter) {
    const { matched, abouts } = await loadComments(scope, docs, status);
    const chapters = await reader.chapters(
      scope.destination,
      matched.map(({ doc }) => doc),
      { abouts },
    );
    const parentIds = [
      ...new Set(
        matched.flatMap(({ doc }) => {
          const documentId = chapters.get(doc.id)?.documentId;
          return documentId ? [documentId] : [];
        }),
      ),
    ];
    const parents = new Map<DocumentId, VisibleDocument | null>(
      await Promise.all(parentIds.map(async (id) => [id, await holder(scope, id)] as const)),
    );
    const anchorIds = [
      ...new Set(
        matched.flatMap(({ doc }) => {
          const chapter = chapters.get(doc.id);
          return chapter?.documentId && chapter.refs.size && parents.get(chapter.documentId)
            ? [chapter.documentId]
            : [];
        }),
      ),
    ];
    const cuts = new Map<DocumentId, AnchorCut>(
      await Promise.all(anchorIds.map(async (id) => [id, await anchors(scope, id)] as const)),
    );
    return matched.map(({ doc, parsed }) => {
      const chapter = chapters.get(doc.id);
      const parent = chapter?.documentId ? parents.get(chapter.documentId) : null;
      const cut = parent ? cuts.get(parent.id) : undefined;
      return thread(
        scope,
        doc,
        parsed,
        parent?.id,
        cut?.filter(({ link }) => link?.ref && chapter?.refs.has(link.ref)),
      );
    });
  }

  async function detail(scope: Scope, doc: VisibleDocument): Promise<WritingCommentThread> {
    const [item] = await threads(scope, [doc]);
    return item;
  }

  async function listChapter(scope: Scope, owner: VisibleDocument, status?: StatusFilter) {
    const cut = owner.storageUrl ? [] : await anchors(scope, owner.id);
    const targets = await documentLinkTargets(
      currentDrizzleDb(deps.db),
      scope.destination,
      cut.map(({ link }) => link?.ref ?? null),
    );
    const links = new Map<DocumentId, Set<string>>();
    const runs = new Map<DocumentId, AnchorCut>();
    for (const run of cut) {
      const ref = run.link?.ref;
      const target = ref && targets.get(ref);
      if (!target) continue;
      const refs = links.get(target) ?? new Set<string>();
      refs.add(ref);
      links.set(target, refs);
      const linked = runs.get(target);
      if (linked) linked.push(run);
      else runs.set(target, [run]);
    }

    const candidates = new Map(
      (await reader.files(scope.destination, scope.listId, [owner])).map((doc) => [doc.id, doc]),
    );
    const extraIds = [...links.keys()].filter((id) => !candidates.has(id));
    for (const doc of await Promise.all(extraIds.map((id) => access.find(scope, id)))) {
      if (doc && isWritingComment(doc)) candidates.set(doc.id, doc);
    }
    const docs = (
      await Promise.all(
        [...candidates.values()].map(async (doc) =>
          (await access.check(scope, doc.id, false)) ? doc : null,
        ),
      )
    ).filter((doc) => doc !== null);
    const { matched, abouts } = await loadComments(scope, docs, status);
    const chapters = await reader.chapters(
      scope.destination,
      matched.map(({ doc }) => doc),
      { known: new Map([[owner.id, links]]), abouts },
    );
    const items = matched.flatMap(({ doc, parsed }) =>
      chapters.get(doc.id)?.documentId === owner.id
        ? [thread(scope, doc, parsed, owner.id, runs.get(doc.id))]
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

  return { locate, chapterOf, holder, canDelete, detail, listWriting };
}
