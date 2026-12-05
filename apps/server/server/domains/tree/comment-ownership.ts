import { COMMENT_FOLDER } from "@meridian/contracts/address";
import { documentComments, documents } from "@meridian/database/schema";
import { and, eq, inArray, isNull, type SQLWrapper, sql } from "drizzle-orm";
import type { DrizzleDb } from "../../shared/drizzle-transaction.js";

export function commentFolderNameSql(name: SQLWrapper) {
  return sql`${name} = ${COMMENT_FOLDER}`;
}

export function writingCommentOwner(metadata: SQLWrapper) {
  return sql<string | null>`(${metadata}->'writingComment'->>'ownerDocumentId')`;
}

export function rememberCommentOwner(
  tx: DrizzleDb,
  commentId: typeof documents.$inferSelect.id,
  ownerId: string,
) {
  return tx
    .update(documents)
    .set({
      metadata: sql`${documents.metadata} || jsonb_build_object(
      'writingComment', coalesce(${documents.metadata}->'writingComment', '{}'::jsonb)
        || jsonb_build_object('ownerDocumentId', ${ownerId}::text)
    )`,
    })
    .where(
      and(eq(documents.id, commentId), sql`${writingCommentOwner(documents.metadata)} is null`),
    );
}

export function commentOwnership(
  tx: DrizzleDb,
  selection: { comments: readonly string[] } | { owners: readonly string[]; projectId: string },
) {
  const owner = sql<string>`coalesce(${writingCommentOwner(documents.metadata)}, ${documentComments.ownerDocumentId}::text)`;
  return tx
    .select({
      commentId: documents.id,
      ownerId: owner,
      durable: sql<boolean>`${writingCommentOwner(documents.metadata)} is not null`,
    })
    .from(documents)
    .leftJoin(documentComments, eq(documentComments.documentId, documents.id))
    .where(
      and(
        isNull(documents.contentPurgedAt),
        sql`${owner} is not null`,
        "comments" in selection
          ? inArray(documents.id, selection.comments)
          : and(eq(documents.projectId, selection.projectId), inArray(owner, selection.owners)),
      ),
    );
}
