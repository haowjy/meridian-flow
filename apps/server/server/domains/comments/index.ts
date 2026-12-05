import type { LoroDocument } from "@meridian/agent-edit/integration";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import type {
  AddCommentInput,
  AddCommentResult,
  CommentLinkSpan,
  CommentListInput,
  CommentListResult,
  CommentReadInput,
  CommentReadResult,
  CommentViewInput,
  RemoveCommentResult,
  ReplyCommentInput,
  RestoreCommentInput,
  RestoreCommentResult,
  SetCommentStatusInput,
  WritingCommentResult,
} from "@meridian/contracts/comments";
import { type DocumentRoom, withSegmentName } from "@meridian/contracts/protocol";
import type { DocumentId, TurnId } from "@meridian/contracts/runtime";
import {
  type WritingCommentMetadata,
  writingCommentMetadata,
} from "@meridian/contracts/writing-comment-metadata";
import type { Database } from "@meridian/database";
import { documentComments, documents } from "@meridian/database/schema";
import {
  formatCommentReply,
  generateCommentSlug,
  parseCommentMarkdown,
  parseCommentReplyForAppend,
  serializeCommentMarkdown,
  updateCommentFrontmatter,
} from "@meridian/markup/comments";
import { childrenOf, ROOT, segmentOf } from "@meridian/project-tree";
import { and, eq, sql } from "drizzle-orm";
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
import type { TreeListStore, TreeReader } from "../tree/index.js";
import {
  markSelection,
  rewrap,
  selectedLinkTargets,
  selection,
  snippet,
  unwrap,
} from "./anchors.js";
import { receiptAt, storeReceipt } from "./delete-receipt.js";
import {
  type CommentActor,
  commentRoom,
  commentScope,
  denied,
  invalid,
  notFound,
  type Scope,
} from "./scope.js";
import { isWritingComment, writingReads } from "./writing-reads.js";

export type { CommentActor } from "./scope.js";
export type Comments = ReturnType<typeof createComments>;

const outputScope = ({ projectId, userId }: CommentActor) => ({
  spaceId: projectId,
  actor: userId,
});
const spansOnly = (spans: readonly CommentLinkSpan[]) =>
  spans.map(({ blockId, from, to }) => ({ blockId, from, to }));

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
  const { locate, indexedOwner, ownerOf, holder, canDelete, detail, listWriting } = writingReads({
    db,
    collab,
    access,
  });
  const tx = () => currentDrizzleDb(db);
  const list = (scope: Scope) => ({ kind: "project" as const, projectId: scope.actor.projectId });
  const treeView = (scope: Scope) => ({
    draft: scope.destination.kind === "draft" ? scope.destination.draftId : null,
  });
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

  async function findPublished(scope: CommentActor, target: string) {
    if (!isUuid(target)) return null;
    const [found] = await deps.outputs.inSpace(outputScope(scope), { target });
    return found ?? null;
  }

  return {
    async list(input: CommentActor & CommentListInput): Promise<CommentListResult> {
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
      const source = input.source ?? "writing";
      const [writing, published] = await Promise.all([
        source === "published" ? [] : listWriting(scope, input, owner),
        source === "writing"
          ? []
          : deps.outputs.inSpace(outputScope(input), {
              output: input.output,
              documentId: owner?.id,
              status: input.status === "all" ? undefined : input.status,
            }),
      ]);
      return { comments: [...writing, ...published] };
    },

    async read(
      input: CommentActor & CommentReadInput & { target: string },
    ): Promise<CommentReadResult> {
      const scope = await access.open(input);
      const doc = input.source === "published" ? null : await access.find(scope, input.target);
      if (doc && isWritingComment(doc) && (await access.check(scope, doc.id, false)))
        return { comment: await detail(scope, doc) };
      const published =
        input.source && input.source !== "writing"
          ? await findPublished(input, input.target)
          : null;
      return published ? { comment: published } : notFound();
    },

    async add(
      input: CommentActor & AddCommentInput & { authorName: string },
    ): Promise<AddCommentResult> {
      const result = await write(input, "add", async () => {
        const scope = await access.open(input, true);
        const owner = await locate(
          scope,
          (input.documentId ?? input.path) as string,
          false,
          true,
          !input.documentId,
        );
        if (owner.storageUrl) return invalid("Comments need a text document");
        const created = await edit(scope, owner.id, async (parent) => {
          const chosen = selection(parent, input.range, input.passage);
          for (const target of selectedLinkTargets(chosen)) {
            const linked = await access.find(scope, target);
            if (linked && isWritingComment(linked) && (await access.check(scope, linked.id, false)))
              return { kind: "overlap" as const, commentDocumentId: linked.id };
          }
          const { result: placed } = await deps.lists.submit({
            lists: [list(scope)],
            make: ([{ writer }]) => {
              const view = treeView(scope);
              const projection = writer.view(view);
              const at = owner.folderId ?? ROOT;
              const folder = childrenOf(projection, at).find(
                (node) => node.kind === "folder" && node.name === COMMENT_FOLDER,
              );
              const folderId =
                folder?.id ??
                writer.create(view, input.userId, {
                  parent: at,
                  kind: "folder",
                  name: COMMENT_FOLDER,
                }).node;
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
              const directory = next.nodes.get(folderId);
              const file = next.nodes.get(record.node);
              if (!directory || !file)
                throw new Error("Comment creation did not stand in its own tree view");
              return {
                id: record.node as DocumentId,
                href: `${segmentOf(directory)}/${withSegmentName(segmentOf(file), (name) => `${name}.md`)}`,
              };
            },
          });
          const linked = markSelection(parent, chosen, {
            ref: `doc:${placed.id}`,
            href: placed.href,
          });
          const metadata: WritingCommentMetadata = {
            ownerDocumentId: owner.id,
            creatorUserId: input.userId,
            originalPassage: linked.length ? snippet(chosen) : null,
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
            created: new Date().toISOString(),
            about: withSegmentName(owner.segment, (name) =>
              owner.fileType === "markdown" ? `${name}.md` : name,
            ),
          });
          const content = await collab.bindMarkdown({
            holder: { documentId: placed.id },
            markdown: source,
            view: scope.destination,
          });
          await edit(scope, placed.id, async (room) => {
            room.insertBlocks(room.blocks().at(-1) ?? null, { blocks: [...content.blocks] });
          });
          if (scope.destination.kind === "live") {
            const { status, author, tags, preview, replyCount } = parseCommentMarkdown(source);
            await tx()
              .insert(documentComments)
              .values({
                documentId: placed.id,
                projectId: input.projectId,
                ownerDocumentId: owner.id,
                status,
                author,
                tags,
                preview,
                replyCount,
              })
              .onConflictDoNothing();
          }
          return { kind: "created" as const, id: placed.id };
        });
        return { scope, created };
      });
      if (result.created.kind === "overlap") return result.created;
      const doc = await locate(result.scope, result.created.id, true, false);
      return { kind: "created", comment: await detail(result.scope, doc) };
    },

    async reply(
      input: CommentActor & ReplyCommentInput & { target: string; authorName: string },
    ): Promise<WritingCommentResult> {
      const { scope, doc } = await write(input, "reply", async () => {
        const scope = await access.open(input, true);
        const doc = await locate(scope, input.target, true, true);
        const reply = {
          author: input.authorName,
          created: new Date().toISOString(),
          body: input.body,
        };
        const bound = await collab.bindMarkdown({
          holder: { documentId: doc.id },
          view: scope.destination,
          markdown: formatCommentReply(reply),
          parse: (codec) => parseCommentReplyForAppend(codec, reply),
        });
        await edit(scope, doc.id, async (room) => {
          room.insertBlocks(room.blocks().at(-1) ?? null, { blocks: [...bound.blocks] });
        });
        return { scope, doc };
      });
      return { comment: await detail(scope, doc) };
    },

    async setStatus(
      input: CommentActor & SetCommentStatusInput & { target: string },
    ): Promise<CommentReadResult> {
      const result = await write(input, "status", async () => {
        const scope = await access.open(input, true);
        const doc = input.source === "published" ? null : await access.find(scope, input.target);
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
        if (!input.source || input.source === "writing") return notFound();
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
        const scope = await access.open(input, true);
        const doc = await locate(scope, input.target, true, true);
        if (!canDelete(scope, doc.metadata)) return denied("You can only delete your own comments");
        const ownerId = await ownerOf(doc);
        const owner = await holder(scope, ownerId, true);
        if (ownerId && !writingCommentMetadata(doc.metadata)) {
          await tx()
            .update(documents)
            .set({
              metadata: sql`jsonb_set(${documents.metadata}, '{writingComment}', jsonb_build_object('ownerDocumentId', ${ownerId}::text))`,
            })
            .where(eq(documents.id, doc.id));
        }
        const { result: deleteId } = await deps.lists.submit({
          lists: [list(scope)],
          make: ([{ writer }]) => writer.delete(treeView(scope), input.userId, doc.id).id,
        });
        const spans = owner
          ? await edit(scope, owner.id, async (room) => unwrap(room, doc.id))
          : [];
        await storeReceipt(db, scope, doc.id, { deleteId, spans });
        await refresh(scope, doc.id);
        void runAfterDrizzleCommit(() => deps.hint(commentRoom(scope, doc.id)));
        return { commentDocumentId: doc.id, deleteId, unwrapped: spansOnly(spans) };
      });
    },

    undoRemove(
      input: CommentActor & RestoreCommentInput & { target: string },
    ): Promise<RestoreCommentResult> {
      return write(input, "restore", async () => {
        const scope = await access.open(input, true);
        if (!isUuid(input.target)) return notFound();
        const id = input.target as DocumentId;
        const [doc] = await tx()
          .select({ metadata: documents.metadata })
          .from(documents)
          .where(and(eq(documents.id, id), eq(documents.projectId, input.projectId)));
        const receipt = doc && receiptAt(doc.metadata, scope);
        if (!doc || !receipt || receipt.deleteId !== input.deleteId) return notFound();
        if (!canDelete(scope, doc.metadata) || !(await access.check(scope, id, true, true)))
          return denied();
        const ownerId =
          (writingCommentMetadata(doc.metadata)?.ownerDocumentId as DocumentId | undefined) ??
          (await indexedOwner(id));
        const owner = await holder(scope, ownerId, true);
        await deps.lists.submit({
          lists: [list(scope)],
          make: ([{ writer }]) => {
            const view = treeView(scope);
            const entry = writer.view(view).trash.find(({ node }) => node === id);
            if (!entry || entry.id !== input.deleteId) return notFound();
            if (writer.restoreEntry(view, input.userId, entry.id) === "unknown") return notFound();
          },
        });
        const restored = owner
          ? await edit(scope, owner.id, async (room) => rewrap(room, id, receipt.spans))
          : [];
        await storeReceipt(db, scope, id, null);
        await refresh(scope, id);
        void runAfterDrizzleCommit(() => deps.hint(commentRoom(scope, id)));
        return { commentDocumentId: id, restored: spansOnly(restored) };
      });
    },
  };
}
