import type { LoroDocument } from "@meridian/agent-edit/integration";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import type {
  AddCommentInput,
  AddCommentResult,
  CommentListInput,
  CommentListResult,
  CommentReadResult,
  CommentViewInput,
  MoveCommentsInput,
  MoveCommentsResult,
  RemoveCommentResult,
  ReplyCommentInput,
  RestoreCommentInput,
  RestoreCommentResult,
  SetCommentStatusInput,
  WritingCommentResult,
} from "@meridian/contracts/comments";
import { type DocumentRoom, withSegmentName } from "@meridian/contracts/protocol";
import type { DocumentId, TurnId } from "@meridian/contracts/runtime";
import type { WritingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { documents } from "@meridian/database/schema";
import type { ShapeBlock } from "@meridian/document-model";
import {
  formatCommentChapterLink,
  formatCommentReply,
  generateCommentSlug,
  parseCommentMarkdown,
  parseCommentReplyForAppend,
  serializeCommentMarkdown,
  updateCommentFrontmatter,
} from "@meridian/markup/comments";
import { firstBodyParagraphLink } from "@meridian/markup/links";
import { childrenOf, ROOT } from "@meridian/project-tree";
import { and, eq } from "drizzle-orm";
import { documentLinkTargets } from "../../shared/document-link-meanings.js";
import {
  currentDrizzleDb,
  runAfterDrizzleCommit,
  runInDrizzleTransaction,
} from "../../shared/drizzle-transaction.js";
import { isUuid } from "../../shared/uuid.js";
import type { CollabDomain, DocumentWriteOrigin } from "../collab/index.js";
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

function isChapterLinkHeaderBlock(block: ShapeBlock | undefined): boolean {
  if (!block || block.kind !== "text" || block.node !== "paragraph") return false;
  if (block.attrs.path || block.attrs.level != null) return false;
  let before = "";
  let after = "";
  let phase: "before" | "link" | "after" = "before";
  let linkKey: string | null = null;
  let linkText = "";
  for (const run of block.inline) {
    if (run.kind !== "text") return false;
    const link = run.marks.link;
    if (link) {
      if (phase === "after") return false;
      const key = JSON.stringify(link);
      if (phase === "before") {
        phase = "link";
        linkKey = key;
      } else if (linkKey !== key) {
        return false;
      }
      linkText += run.text;
    } else if (phase === "before") {
      before += run.text;
    } else {
      phase = "after";
      after += run.text;
    }
  }
  return (
    phase !== "before" && linkText.length > 0 && /^\s*On\s+$/.test(before) && /^:\s*$/.test(after)
  );
}

function chapterHrefFor(chapter: { segment: string; fileType: string }): string {
  return `../${withSegmentName(chapter.segment, (name) =>
    chapter.fileType === "markdown" ? `${name}.md` : name,
  )}`;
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
  const { locate, canDelete, detail, listWriting, chaptersOf } = writingReads({
    db,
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
        const chapterHref = chapterHrefFor(owner);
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
          chapterLink: { label: owner.name, href: chapterHref },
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

    move(input: CommentActor & MoveCommentsInput): Promise<MoveCommentsResult> {
      return write(input, "move", async () => {
        const scope = await access.open(input);
        const dest = await locate(scope, input.toDocumentId, false, true);
        if (dest.storageUrl) return invalid("Comments need a text document");
        const uniqueIds = [...new Set(input.commentIds)];
        const lookedUp = await Promise.all(
          uniqueIds.map(async (id) => {
            const doc = await access.find(scope, id);
            if (!doc || !isWritingComment(doc)) return null;
            return (await access.check(scope, doc.id, true)) ? doc : null;
          }),
        );
        const candidates = lookedUp.filter((doc) => doc !== null);
        if (candidates.length === 0) return { moved: [] };

        const owners = await chaptersOf(scope, candidates);
        const toMove: Array<{ doc: (typeof candidates)[number]; fromDocumentId: string | null }> =
          [];
        for (const doc of candidates) {
          const currentOwner = owners.get(doc.id);
          if (input.fromDocumentId && currentOwner !== input.fromDocumentId) continue;
          if (currentOwner === dest.id) continue;
          toMove.push({ doc, fromDocumentId: currentOwner ?? null });
        }
        if (toMove.length === 0) return { moved: [] };

        await deps.lists.submit({
          lists: [list(scope)],
          make: ([{ writer }]) => {
            const view = treeView(scope);
            const projection = writer.view(view);
            const at = dest.folderId ?? ROOT;
            const existing = childrenOf(projection, at).find(
              (node) => node.kind === "folder" && node.name === COMMENT_FOLDER,
            );
            if (
              existing &&
              toMove.every(({ doc }) => projection.nodes.get(doc.id)?.parent === existing.id)
            ) {
              return;
            }
            const folderId = ensureCommentFolder(writer, view, input.userId, at);
            for (const { doc } of toMove) {
              if (projection.nodes.get(doc.id)?.parent !== folderId) {
                writer.move(view, input.userId, doc.id, folderId);
              }
            }
          },
        });

        const chapterMarkdown = formatCommentChapterLink({
          label: dest.name,
          href: chapterHrefFor(dest),
        });
        const moved: MoveCommentsResult["moved"] = [];
        for (const { doc, fromDocumentId } of toMove) {
          const bound = await collab.bindMarkdown({
            holder: { documentId: doc.id },
            markdown: chapterMarkdown,
            view: scope.destination,
          });
          await edit(scope, doc.id, async (room) => {
            const top = room.top();
            const first = top[0];
            const hasFrontmatter = first?.kind === "text" && first.node === "frontmatter";
            const after = hasFrontmatter ? room.ref(first.id) : null;
            const firstBody = hasFrontmatter ? top[1] : top[0];
            room.insertBlocks(after, { blocks: [...bound.blocks] });
            if (isChapterLinkHeaderBlock(firstBody) && firstBody) {
              room.deleteBlock(room.ref(firstBody.id));
            }
          });
          void runAfterDrizzleCommit(() => deps.hint(commentRoom(scope, doc.id)));
          moved.push({ commentDocumentId: doc.id, fromDocumentId });
        }
        return { moved };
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
  };
}
