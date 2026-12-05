import type {
  CreateOutputCommentInput,
  OutputCommentStatus,
  OutputCommentSummary,
  PublicOutputComment,
} from "@meridian/contracts/outputs";
import type { UserId } from "@meridian/contracts/runtime";
import { outputComments, outputTargets, projects } from "@meridian/database/schema";
import { and, asc, eq, or, sql } from "drizzle-orm";
import { createError } from "nitro/h3";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { requireSpaceRole } from "../projects/index.js";
import type { createAuthorOutputs, OutputActor, OutputScope } from "./author-outputs.js";
import { activeOutputTarget, type createPublicationReader, outputNotFound } from "./publication.js";
import type { SnapshotDependencies } from "./snapshot-builder.js";

type Comment = typeof outputComments.$inferSelect;
type Publication = ReturnType<typeof createPublicationReader>;
type PublishedOutput = Awaited<ReturnType<Publication["resolve"]>>;
type SignedInAuthor = { userId: UserId; name: string };

export const OUTPUT_COMMENT_BODY_BYTES = 8 * 1024;
export const OUTPUT_COMMENT_ANCHOR_BYTES = 2 * 1024;

function commentSummary(row: Comment): OutputCommentSummary {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

function publicComment(row: Comment): PublicOutputComment {
  const { id, itemKey, parentId, authorName, anchor, body, status, createdAt, updatedAt } =
    commentSummary(row);
  return { id, itemKey, parentId, authorName, anchor, body, status, createdAt, updatedAt };
}

export function createOutputComments(
  deps: SnapshotDependencies,
  author: ReturnType<typeof createAuthorOutputs>,
  publication: Publication,
) {
  const tx = () => currentDrizzleDb(deps.db);

  function ensureEnabled({ target }: PublishedOutput) {
    if (target.config.allowComments === false)
      throw createError({ statusCode: 403, message: "Comments are turned off for this output" });
  }

  async function inSpace(
    scope: OutputActor,
    filter: { output?: string; target?: string; status?: OutputCommentStatus; documentId?: string },
  ) {
    await requireSpaceRole(deps, scope.spaceId, scope.actor, "read");
    const rows = await tx()
      .select({ comment: outputComments, output: outputTargets.title })
      .from(outputComments)
      .innerJoin(outputTargets, eq(outputTargets.id, outputComments.outputTargetId))
      .innerJoin(projects, eq(projects.id, outputTargets.spaceId))
      .where(
        and(
          eq(outputTargets.spaceId, scope.spaceId as typeof outputTargets.$inferSelect.spaceId),
          activeOutputTarget(),
          filter.output === undefined
            ? undefined
            : or(
                eq(sql`${outputTargets.id}::text`, filter.output),
                eq(outputTargets.slug, filter.output),
                eq(outputTargets.title, filter.output),
              ),
          filter.target === undefined ? undefined : eq(outputComments.id, filter.target),
          filter.status === undefined ? undefined : eq(outputComments.status, filter.status),
          filter.documentId === undefined
            ? undefined
            : eq(
                outputComments.sourceDocumentId,
                filter.documentId as typeof outputComments.$inferSelect.sourceDocumentId & string,
              ),
        ),
      )
      .orderBy(asc(outputComments.createdAt), asc(outputComments.id));
    return rows.map(({ comment, output }) => ({
      ...commentSummary(comment),
      source: "published" as const,
      output,
    }));
  }

  return {
    inSpace,
    async list(scope: OutputScope) {
      const target = await author.requireTarget(scope, "read");
      return (
        await tx()
          .select()
          .from(outputComments)
          .where(eq(outputComments.outputTargetId, target.id))
          .orderBy(asc(outputComments.createdAt), asc(outputComments.id))
      ).map(commentSummary);
    },
    update(scope: OutputScope, commentId: string, status: OutputCommentStatus) {
      return author.write(scope.spaceId, async () => {
        const target = await author.requireTarget(scope, "comment");
        const [row] = await tx()
          .update(outputComments)
          .set({ status, updatedAt: new Date() })
          .where(
            and(eq(outputComments.outputTargetId, target.id), eq(outputComments.id, commentId)),
          )
          .returning();
        return row ? commentSummary(row) : outputNotFound();
      });
    },
    async listPublic(published: PublishedOutput) {
      ensureEnabled(published);
      return (
        await tx()
          .select()
          .from(outputComments)
          .where(eq(outputComments.snapshotId, published.snapshot.id))
          .orderBy(asc(outputComments.createdAt), asc(outputComments.id))
      ).map(publicComment);
    },
    ensureEnabled,
    async createPublic(
      credential: string,
      expected: PublishedOutput,
      input: CreateOutputCommentInput,
      user: SignedInAuthor | null,
    ) {
      if (
        Buffer.byteLength(input.body) > OUTPUT_COMMENT_BODY_BYTES ||
        Buffer.byteLength(JSON.stringify(input.anchor)) > OUTPUT_COMMENT_ANCHOR_BYTES
      )
        throw createError({ statusCode: 413, message: "Comment body or anchor is too large" });

      return author.write(expected.target.spaceId, async () => {
        const published = await publication.resolve(credential);
        ensureEnabled(published);
        const { target, snapshot, token } = published;
        if (target.id !== expected.target.id || snapshot.id !== expected.snapshot.id)
          throw createError({ statusCode: 409, message: "The published snapshot changed" });
        const authorName =
          user?.name || input.authorName || token?.label || (user ? "Reader" : null);
        if (!authorName)
          throw createError({ statusCode: 400, message: "An author name is required" });
        const item = await publication.item(snapshot.id, input.itemKey, "document");
        if (input.parentId) {
          const [parent] = await tx()
            .select({ id: outputComments.id })
            .from(outputComments)
            .where(
              and(
                eq(outputComments.id, input.parentId),
                eq(outputComments.outputTargetId, target.id),
                eq(outputComments.snapshotId, snapshot.id),
                eq(outputComments.itemKey, item.itemKey),
              ),
            );
          if (!parent)
            throw createError({
              statusCode: 422,
              message: "Parent is not a comment on this item",
            });
        }
        const [row] = await tx()
          .insert(outputComments)
          .values({
            outputTargetId: target.id,
            snapshotId: snapshot.id,
            itemKey: item.itemKey,
            sourceDocumentId: item.sourceDocumentId,
            parentId: input.parentId,
            authorUserId: user?.userId,
            authorName,
            body: input.body,
            anchor: input.anchor,
          })
          .returning();
        return publicComment(row);
      });
    },
  };
}
