import type { LoroDocument } from "@meridian/agent-edit/integration";
import { type DraftId, importNodeId, spellDocumentHref } from "@meridian/contracts";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import type {
  AddCommentInput,
  AddCommentResult,
  CommentListInput,
  CommentListResult,
  CommentReadResult,
  CommentViewInput,
  RemoveCommentResult,
  ReplyCommentInput,
  RestoreCommentInput,
  RestoreCommentResult,
  SetCommentStatusInput,
  WritingCommentResult,
} from "@meridian/contracts/comments";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId, TurnId } from "@meridian/contracts/runtime";
import type { WritingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { documents } from "@meridian/database/schema";
import {
  formatCommentReply,
  generateCommentSlug,
  type PassageQuote,
  parseCommentMarkdown,
  parseCommentReplyForAppend,
  serializeCommentMarkdown,
  updateCommentFrontmatter,
} from "@meridian/markup/comments";
import { firstBodyParagraphLink } from "@meridian/markup/links";
import { childrenOf, LIVE, ROOT } from "@meridian/project-tree";
import { and, eq, inArray } from "drizzle-orm";
import { documentLinkTargets } from "../../shared/document-link-meanings.js";
import {
  currentDrizzleDb,
  runAfterDrizzleCommit,
  runInDrizzleTransaction,
} from "../../shared/drizzle-transaction.js";
import { isUuid } from "../../shared/uuid.js";
import type { CollabDomain, DocumentWriteOrigin } from "../collab/index.js";
import type { DocxComment } from "../file-intake/index.js";
import type { FileAccess } from "../file-policy/index.js";
import type { Outputs } from "../outputs/index.js";
import { hasSpaceRole } from "../projects/index.js";
import { isWritingComment, LIVE_TREE, type TreeListStore, type TreeReader } from "../tree/index.js";
import { commentMarkSpans, extractQuote, markSelection, quoteRange, selection } from "./anchors.js";
import {
  type CommentActor,
  commentRoom,
  commentScope,
  denied,
  invalid,
  notFound,
  type Scope,
} from "./scope.js";
import { writingReads } from "./writing-reads.js";

export type { CommentActor } from "./scope.js";
export type Comments = ReturnType<typeof createComments>;

const outputScope = ({ projectId, userId }: CommentActor) => ({
  spaceId: projectId,
  actor: userId,
});

function chapterLinkFor(chapter: { name: string; path: string }) {
  return {
    label: chapter.name,
    href: spellDocumentHref(null, { kind: "document", uri: chapter.path }),
  };
}

type DocxCommentThread = {
  root: DocxComment;
  replies: DocxComment[];
  commentId: DocumentId;
};

function groupDocxComments(
  projectId: string,
  importId: string,
  entryId: string,
  comments: readonly DocxComment[],
  fallbackDate: string,
): DocxCommentThread[] {
  const byId = new Map(comments.map((comment) => [comment.id, comment]));
  const rootOf = (comment: DocxComment): DocxComment => {
    const seen = new Set<string>([comment.id]);
    let current = comment;
    while (current.parentId && !seen.has(current.parentId)) {
      const parent = byId.get(current.parentId);
      if (!parent) break;
      seen.add(parent.id);
      current = parent;
    }
    return current;
  };
  const grouped = new Map<
    string,
    { root: DocxComment; replies: { comment: DocxComment; order: number }[] }
  >();
  for (const [order, comment] of comments.entries()) {
    const root = rootOf(comment);
    let thread = grouped.get(root.id);
    if (!thread) {
      thread = { root, replies: [] };
      grouped.set(root.id, thread);
    }
    if (comment.id !== root.id) thread.replies.push({ comment, order });
  }
  return [...grouped.values()].map(({ root, replies }) => {
    replies.sort((a, b) => {
      const aDate = a.comment.date ?? fallbackDate;
      const bDate = b.comment.date ?? fallbackDate;
      return aDate < bDate ? -1 : aDate > bDate ? 1 : a.order - b.order;
    });
    return {
      root,
      replies: replies.map((item) => item.comment),
      commentId: importNodeId({
        projectId,
        importId,
        rootId: 0,
        kind: "derived",
        path: `docx-comment:${entryId}:${root.id}`,
      }) as DocumentId,
    };
  });
}

export function createComments(deps: {
  db: Database;
  lists: TreeListStore;
  tree: TreeReader;
  collab: CollabDomain;
  files: FileAccess;
  outputs: Outputs["comments"];
  hint(room: DocumentRoom): void;
}) {
  const { db, collab } = deps;
  const access = commentScope(deps);
  const { locate, canDelete, detail, listWriting } = writingReads({
    db,
    tree: deps.tree,
    collab,
    access,
  });
  const tx = () => currentDrizzleDb(db);
  const list = (scope: Scope) => ({ kind: "project" as const, projectId: scope.actor.projectId });
  const treeView = (scope: Scope) => ({
    draft: scope.destination.kind === "draft" ? scope.destination.draftId : null,
  });
  type TreeWriter = Parameters<Parameters<TreeListStore["submit"]>[0]["make"]>[0][number]["writer"];
  function ensureCommentFolder(
    writer: TreeWriter,
    view: ReturnType<typeof treeView>,
    userId: string,
    parent: string,
  ) {
    const projection = writer.view(view);
    const existing = childrenOf(projection, parent).find(
      (node) => node.kind === "folder" && node.name === COMMENT_FOLDER,
    );
    return (
      existing?.id ??
      writer.create(view, userId, {
        parent,
        kind: "folder",
        name: COMMENT_FOLDER,
      }).node
    );
  }
  function write<T>(input: CommentActor, action: string, run: () => Promise<T>) {
    return runInDrizzleTransaction(
      db,
      {
        label: `comments.${action}`,
        writeKeys: { projects: [input.projectId] },
        retryMissingWriteKeys: true,
      },
      run,
    );
  }

  function origin(scope: Scope): DocumentWriteOrigin {
    return scope.actor.agent
      ? { type: "agent", actorTurnId: scope.actor.agent.turnId as TurnId }
      : { type: "user", actorUserId: scope.actor.userId };
  }

  function refresh(scope: Scope, documentId: DocumentId) {
    if (scope.destination.kind === "live")
      return runAfterDrizzleCommit(() => collab.refreshDocumentProjection({ documentId }));
  }

  async function edit<T>(
    scope: Scope,
    documentId: DocumentId,
    run: (doc: LoroDocument) => Promise<T>,
  ) {
    const result = await collab.editMarkdownRoom(
      { documentId, view: scope.destination, origin: origin(scope) },
      run,
    );
    await refresh(scope, documentId);
    return result;
  }

  async function appendReply(
    scope: Scope,
    documentId: DocumentId,
    input: { authorName: string; authorUserId?: string; body: string },
  ) {
    const reply = {
      author: input.authorName,
      authorUserId: input.authorUserId,
      authorThreadId: scope.actor.agent?.threadId,
      created: new Date().toISOString(),
      body: input.body,
    };
    const bound = await collab.bindMarkdown({
      holder: { documentId },
      view: scope.destination,
      markdown: formatCommentReply(reply),
      parse: (codec) => parseCommentReplyForAppend(codec, reply),
    });
    await edit(scope, documentId, async (room) => {
      room.insertBlocks(room.blocks().at(-1) ?? null, { blocks: [...bound.blocks] });
    });
  }

  async function findPublished(scope: CommentActor, target: string) {
    if (!isUuid(target)) return null;
    const [found] = await deps.outputs.inSpace(outputScope(scope), { target });
    return found ?? null;
  }

  return {
    async list(
      input: CommentActor & Partial<CommentListInput>,
      includePublished = false,
    ): Promise<CommentListResult> {
      const scope = await access.open(input);
      const owner =
        input.documentId || input.path
          ? await locate(
              scope,
              (input.documentId ?? input.path) as string,
              false,
              false,
              !input.documentId,
            )
          : undefined;
      const [writing, published] = await Promise.all([
        listWriting(scope, owner, input.status),
        includePublished
          ? deps.outputs.inSpace(outputScope(input), {
              documentId: owner?.id,
              status: input.status === "all" ? undefined : input.status,
            })
          : [],
      ]);
      return { comments: [...writing, ...published] };
    },

    async read(
      input: CommentActor & CommentViewInput & { target: string },
      includePublished = false,
    ): Promise<CommentReadResult> {
      const scope = await access.open(input);
      const doc = await access.find(scope, input.target);
      if (doc && isWritingComment(doc) && (await access.check(scope, doc.id, false)))
        return { comment: await detail(scope, doc) };
      const published = includePublished ? await findPublished(input, input.target) : null;
      return published ? { comment: published } : notFound();
    },

    async add(
      input: CommentActor & AddCommentInput & { authorName: string; authorUserId?: string },
    ): Promise<AddCommentResult> {
      const result = await write(input, "add", async () => {
        const scope = await access.open(input);
        const owner = await locate(
          scope,
          (input.documentId ?? input.path) as string,
          false,
          true,
          !input.documentId,
        );
        if (owner.storageUrl) return invalid("Comments need a text document");
        const { chosen, extracted } =
          input.range || input.passage
            ? await collab.readMarkdownRoom(commentRoom(scope, owner.id), async (parent) => {
                const runs = selection(parent, input.range, input.passage);
                return { chosen: runs, extracted: extractQuote(parent, runs) };
              })
            : { chosen: [], extracted: null };
        const passageNotFound = !!input.passage && chosen.length === 0;
        const { result: placed } = await deps.lists.submit({
          lists: [list(scope)],
          make: ([{ writer }]) => {
            const view = treeView(scope);
            const folderId = ensureCommentFolder(
              writer,
              view,
              input.userId,
              owner.folderId ?? ROOT,
            );
            const projection = writer.view(view);
            const slugs = childrenOf(projection, folderId).map((node) =>
              node.name.replace(/\.md$/, ""),
            );
            const name = generateCommentSlug(input.body, slugs);
            const record = writer.create(view, input.userId, {
              parent: folderId,
              kind: "document",
              name,
              filetype: "markdown",
            });
            const next = writer.view(view);
            if (!next.nodes.get(folderId) || !next.nodes.get(record.node))
              throw new Error("Comment creation did not stand in its own tree view");
            return { id: record.node as DocumentId };
          },
        });
        if (chosen.some((run) => run.markable)) {
          await edit(scope, owner.id, async (parent) => {
            markSelection(parent, chosen, placed.id);
          });
        }
        const metadata: WritingCommentMetadata = {
          creatorUserId: input.userId,
        };
        await tx()
          .update(documents)
          .set({ metadata: { writingComment: metadata } })
          .where(eq(documents.id, placed.id));
        const source = serializeCommentMarkdown({
          body: input.body,
          replies: [],
          tags: input.tags ?? [],
          status: "open",
          author: input.authorName,
          authorUserId: input.authorUserId,
          authorThreadId: scope.actor.agent?.threadId,
          created: new Date().toISOString(),
          ...(extracted ?? {}),
          chapterLink: chapterLinkFor(owner),
        });
        const content = await collab.bindMarkdown({
          holder: { documentId: placed.id },
          markdown: source,
          view: scope.destination,
        });
        await edit(scope, placed.id, async (room) => {
          room.insertBlocks(room.blocks().at(-1) ?? null, { blocks: [...content.blocks] });
        });
        return {
          scope,
          created: { kind: "created" as const, id: placed.id, passageNotFound },
        };
      });
      const {
        scope,
        created: { id, ...outcome },
      } = result;
      const doc = await locate(scope, id, true, false);
      return { ...outcome, comment: await detail(scope, doc) };
    },

    async reply(
      input: CommentActor &
        ReplyCommentInput & { target: string; authorName: string; authorUserId?: string },
    ): Promise<WritingCommentResult> {
      const { scope, doc } = await write(input, "reply", async () => {
        const scope = await access.open(input);
        const doc = await locate(scope, input.target, true, true);
        await appendReply(scope, doc.id, input);
        return { scope, doc };
      });
      return { comment: await detail(scope, doc) };
    },

    async setStatus(
      input: CommentActor & SetCommentStatusInput & { target: string },
      includePublished = false,
    ): Promise<CommentReadResult> {
      const result = await write(input, "status", async () => {
        const scope = await access.open(input);
        const doc = await access.find(scope, input.target);
        if (doc && isWritingComment(doc)) {
          if (!(await access.check(scope, doc.id, true))) return denied();
          await edit(scope, doc.id, async (room) => {
            const first = room.top()[0];
            const existing = first?.kind === "text" && first.node === "frontmatter" ? first : null;
            const yaml =
              existing?.inline.map((run) => (run.kind === "text" ? run.text : "")).join("") ?? "";
            const source = existing ? `---\n${yaml}\n---\n` : "";
            const updated = updateCommentFrontmatter(source, { status: input.status });
            if (updated === source) return;
            const [frontmatter, ...preserved] = collab.bindStatic(updated, "markdown").blocks;
            if (existing) {
              const text = frontmatter.textContent;
              if (text === yaml) return;
              const applied = room.apply([
                {
                  kind: "text",
                  block: existing.id,
                  formats: [],
                  splices: [
                    { from: 0, to: yaml.length, content: [{ kind: "text", text, marks: {} }] },
                  ],
                },
              ]);
              if (!applied.ok) throw new Error(applied.message);
              if (preserved.length) room.insertBlocks(room.ref(existing.id), { blocks: preserved });
            } else {
              room.insertBlocks(null, { blocks: [frontmatter] });
            }
          });
          return { kind: "writing" as const, scope, doc };
        }
        if (!includePublished) return notFound();
        if (!hasSpaceRole(scope.role, "edit")) return denied();
        if (input.agent) {
          const grant = await deps.files.authorizeAt(
            input.agent.principal,
            {
              kind: "container",
              mount: { kind: "space", mode: "draftable" },
              owner: { scope: "project", projectId: input.projectId },
            },
            { kind: "live" },
            "edit",
          );
          if ("denied" in grant || (await deps.files.confirmEdit([grant])).length) return denied();
        }
        const found = await findPublished(input, input.target);
        if (!found) return notFound();
        const changed = await deps.outputs.update(
          {
            ...outputScope(input),
            outputId: found.outputTargetId,
          },
          found.id,
          input.status,
        );
        return { kind: "published" as const, comment: { ...found, ...changed } };
      });
      return {
        comment:
          result.kind === "writing" ? await detail(result.scope, result.doc) : result.comment,
      };
    },

    remove(
      input: CommentActor & CommentViewInput & { target: string },
    ): Promise<RemoveCommentResult> {
      return write(input, "remove", async () => {
        const scope = await access.open(input);
        const doc = await locate(scope, input.target, true, true);
        if (!canDelete(scope, doc.metadata)) return denied("You can only delete your own comments");
        const { result: deleteId } = await deps.lists.submit({
          lists: [list(scope)],
          make: ([{ writer }]) => writer.delete(treeView(scope), input.userId, doc.id).id,
        });
        await refresh(scope, doc.id);
        void runAfterDrizzleCommit(() => deps.hint(commentRoom(scope, doc.id)));
        return { commentDocumentId: doc.id, deleteId };
      });
    },

    undoRemove(
      input: CommentActor & RestoreCommentInput & { target: string },
    ): Promise<RestoreCommentResult> {
      return write(input, "restore", async () => {
        const scope = await access.open(input);
        if (!isUuid(input.target)) return notFound();
        const id = input.target as DocumentId;
        const [doc] = await tx()
          .select({ metadata: documents.metadata })
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.projectId, input.projectId)));
        if (!doc) return notFound();
        if (!canDelete(scope, doc.metadata) || !(await access.check(scope, id, true, true)))
          return denied();
        await deps.lists.submit({
          lists: [list(scope)],
          make: ([{ writer }]) => {
            const view = treeView(scope);
            const entry = writer.view(view).trash.find(({ node }) => node === id);
            if (!entry || entry.id !== input.deleteId) return notFound();
            if (writer.restoreEntry(view, input.userId, entry.id) === "unknown") return notFound();
          },
        });
        await refresh(scope, id);
        void runAfterDrizzleCommit(() => deps.hint(commentRoom(scope, id)));
        return { commentDocumentId: id };
      });
    },

    async attachImportedComments(commentIds: readonly DocumentId[]): Promise<void> {
      if (commentIds.length === 0) return;
      type PendingAttach = {
        commentId: DocumentId;
        ref: string;
        quote: string;
        prefix?: string;
        suffix?: string;
        quoteLength?: number;
      };
      const pending: PendingAttach[] = [];
      for (const commentId of commentIds) {
        const [blocksResult, mdResult] = await Promise.all([
          collab.readEffectiveBlocks({ destination: "live", documentId: commentId }),
          collab.readEffectiveMarkdown({ destination: "live", documentId: commentId }),
        ]);
        if (!blocksResult.ok || !mdResult.ok) continue;
        const parsed = parseCommentMarkdown(mdResult.value.content);
        if (!parsed.quote) continue;
        const link = firstBodyParagraphLink(blocksResult.value.content);
        if (!link?.attrs.ref) continue;
        pending.push({
          commentId,
          ref: link.attrs.ref,
          quote: parsed.quote,
          ...(parsed.prefix ? { prefix: parsed.prefix } : {}),
          ...(parsed.suffix ? { suffix: parsed.suffix } : {}),
          ...(parsed.quoteLength !== undefined ? { quoteLength: parsed.quoteLength } : {}),
        });
      }
      if (pending.length === 0) return;
      const targets = await documentLinkTargets(
        tx(),
        LIVE_TREE,
        pending.map((item) => item.ref),
      );
      const byChapter = new Map<DocumentId, PendingAttach[]>();
      for (const item of pending) {
        const chapterId = targets.get(item.ref);
        if (!chapterId) continue;
        const list = byChapter.get(chapterId) ?? [];
        list.push(item);
        byChapter.set(chapterId, list);
      }
      for (const [chapterId, items] of byChapter) {
        const found = await deps.tree.findById(LIVE_TREE, chapterId);
        if (found.kind !== "found" || found.document.storageUrl || isWritingComment(found.document))
          continue;
        await collab.editMarkdownRoom(
          { documentId: chapterId, view: LIVE_TREE, origin: { type: "system" } },
          async (doc) => {
            const existing = commentMarkSpans(doc);
            for (const item of items) {
              if (existing.has(item.commentId)) continue;
              const range = quoteRange(doc, item);
              if (!range) continue;
              const runs = selection(doc, range);
              if (runs.some((run) => run.markable)) {
                markSelection(doc, runs, item.commentId);
              }
            }
          },
        );
      }
    },

    async importDocxComments(input: {
      projectId: string;
      userId: string;
      importId: string;
      entryId: string;
      documentId: DocumentId;
      comments: readonly DocxComment[];
      anchorTarget: "original" | "accepted";
      fallbackDate: string;
    }): Promise<{ draftAnchors: { commentId: DocumentId; quote: PassageQuote }[] }> {
      const threads = groupDocxComments(
        input.projectId,
        input.importId,
        input.entryId,
        input.comments,
        input.fallbackDate,
      );
      if (threads.length === 0) return { draftAnchors: [] };

      return runInDrizzleTransaction(
        db,
        {
          label: "comments.importDocx",
          writeKeys: { projects: [input.projectId] },
          retryMissingWriteKeys: true,
        },
        async () => {
          const found = await deps.tree.findById(LIVE_TREE, input.documentId);
          if (
            found.kind !== "found" ||
            found.document.storageUrl ||
            isWritingComment(found.document)
          )
            return { draftAnchors: [] };
          const owner = found.document;

          const existingRows = await tx()
            .select({ id: documents.id })
            .from(documents)
            .where(
              and(
                eq(documents.projectId, input.projectId),
                inArray(
                  documents.id,
                  threads.map((thread) => thread.commentId),
                ),
              ),
            );
          const existingIds = new Set(existingRows.map((row) => row.id));
          const toCreate = threads.filter((thread) => !existingIds.has(thread.commentId));

          if (toCreate.length > 0) {
            await deps.lists.submit({
              lists: [{ kind: "project", projectId: input.projectId }],
              make: ([{ writer }]) => {
                const folderId = ensureCommentFolder(
                  writer,
                  LIVE,
                  input.userId,
                  owner.folderId ?? ROOT,
                );
                const projection = writer.view(LIVE);
                const slugs = childrenOf(projection, folderId).map((node) =>
                  node.name.replace(/\.md$/, ""),
                );
                for (const thread of toCreate) {
                  if (projection.nodes.has(thread.commentId)) continue;
                  const name = generateCommentSlug(thread.root.body, slugs);
                  slugs.push(name.replace(/\.md$/, ""));
                  writer.create(LIVE, input.userId, {
                    node: thread.commentId,
                    parent: folderId,
                    kind: "document",
                    name,
                    filetype: "markdown",
                  });
                }
              },
            });

            const metadata: WritingCommentMetadata = { creatorUserId: input.userId };
            await tx()
              .update(documents)
              .set({ metadata: { writingComment: metadata } })
              .where(
                inArray(
                  documents.id,
                  toCreate.map((thread) => thread.commentId),
                ),
              );

            const chapterLink = chapterLinkFor(owner);
            for (const thread of toCreate) {
              const quote =
                input.anchorTarget === "original"
                  ? (thread.root.anchors.original ?? thread.root.anchors.accepted)
                  : (thread.root.anchors.accepted ?? thread.root.anchors.original);
              const source = serializeCommentMarkdown({
                body: thread.root.body,
                replies: thread.replies.map((reply) => ({
                  author: reply.author,
                  created: reply.date ?? input.fallbackDate,
                  body: reply.body,
                })),
                tags: [],
                status: thread.root.resolved ? "resolved" : "open",
                author: thread.root.author,
                created: thread.root.date ?? input.fallbackDate,
                ...(quote ?? {}),
                chapterLink,
              });
              const content = await collab.bindMarkdown({
                holder: { documentId: thread.commentId },
                markdown: source,
                view: LIVE_TREE,
              });
              await collab.editMarkdownRoom(
                { documentId: thread.commentId, view: LIVE_TREE, origin: { type: "system" } },
                async (room) => {
                  room.insertBlocks(room.blocks().at(-1) ?? null, { blocks: [...content.blocks] });
                },
              );
              await runAfterDrizzleCommit(() =>
                collab.refreshDocumentProjection({ documentId: thread.commentId }),
              );
            }
          }

          const liveAnchors: { commentId: DocumentId; quote: PassageQuote }[] = [];
          const draftAnchors: { commentId: DocumentId; quote: PassageQuote }[] = [];
          for (const thread of threads) {
            if (input.anchorTarget === "original") {
              if (!thread.root.onInsertedText && thread.root.anchors.original) {
                liveAnchors.push({
                  commentId: thread.commentId,
                  quote: thread.root.anchors.original,
                });
              }
              if (thread.root.anchors.accepted) {
                draftAnchors.push({
                  commentId: thread.commentId,
                  quote: thread.root.anchors.accepted,
                });
              }
            } else if (thread.root.anchors.accepted) {
              liveAnchors.push({
                commentId: thread.commentId,
                quote: thread.root.anchors.accepted,
              });
            }
          }

          if (liveAnchors.length > 0) {
            await collab.editMarkdownRoom(
              { documentId: input.documentId, view: LIVE_TREE, origin: { type: "system" } },
              async (doc) => {
                const existingMarks = commentMarkSpans(doc);
                for (const item of liveAnchors) {
                  if (existingMarks.has(item.commentId)) continue;
                  const range = quoteRange(doc, item.quote);
                  if (!range) continue;
                  const runs = selection(doc, range);
                  if (runs.some((run) => run.markable)) {
                    markSelection(doc, runs, item.commentId);
                  }
                }
              },
            );
            await runAfterDrizzleCommit(() =>
              collab.refreshDocumentProjection({ documentId: input.documentId }),
            );
          }

          return { draftAnchors };
        },
      );
    },

    async anchorCommentsInDraft(input: {
      projectId: string;
      documentId: DocumentId;
      draftId: DraftId;
      items: readonly { commentId: DocumentId; quote: PassageQuote }[];
    }): Promise<void> {
      if (input.items.length === 0) return;
      await runInDrizzleTransaction(
        db,
        {
          label: "comments.anchorDraft",
          writeKeys: { projects: [input.projectId] },
          retryMissingWriteKeys: true,
        },
        async () => {
          await collab.editMarkdownRoom(
            {
              documentId: input.documentId,
              view: { kind: "draft", draftId: input.draftId },
              origin: { type: "system" },
            },
            async (doc) => {
              const existingMarks = commentMarkSpans(doc);
              for (const item of input.items) {
                if (existingMarks.has(item.commentId)) continue;
                const range = quoteRange(doc, item.quote);
                if (!range) continue;
                const runs = selection(doc, range);
                if (runs.some((run) => run.markable)) {
                  markSelection(doc, runs, item.commentId);
                }
              }
            },
          );
        },
      );
    },
  };
}
