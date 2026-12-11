import type { DocumentId, UserId } from "@meridian/contracts";
import { type Filetype, sourceAddress } from "@meridian/contracts/protocol";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import { documents, projects, threads, uploadIntakes } from "@meridian/database/schema";
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { currentDrizzleDb, type DrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";

export async function loadChatUploadRows(
  db: DrizzleDb,
  selection: { ids: readonly string[] } | { projectId: string; chatId: string; path?: string },
) {
  const ids = "ids" in selection ? selection.ids.filter(isUuid) : null;
  if (ids?.length === 0) return [];
  return currentDrizzleDb(db)
    .select({
      documentId: uploadIntakes.documentId,
      intakeId: uploadIntakes.intakeId,
      projectId: uploadIntakes.projectId,
      chatId: sql<string>`${uploadIntakes.ownerThreadId}`,
      chatRef: threads.ref,
      visibility: sql<ThreadVisibility>`coalesce(${threads.visibility}, 'private')`,
      createdByUserId: sql<UserId>`coalesce(${threads.createdByUserId}, ${uploadIntakes.actorUserId})`,
      hidden: sql<boolean>`${threads.deletedAt} IS NOT NULL`,
      path: sql<string>`${uploadIntakes.finalPath}`,
      filetype: sql<Filetype>`${uploadIntakes.fileType}`,
      projectDeletedAt: projects.deletedAt,
      attachedAt: uploadIntakes.updatedAt,
      updatedAt: documents.updatedAt,
      storageUrl: documents.storageUrl,
      contentPurgedAt: documents.contentPurgedAt,
      mimeType: documents.mimeType,
      sizeBytes: documents.sizeBytes,
      hasPreview: documents.hasPreview,
      imageWidth: documents.imageWidth,
      imageHeight: documents.imageHeight,
      previewWidth: documents.previewWidth,
      previewHeight: documents.previewHeight,
    })
    .from(uploadIntakes)
    .innerJoin(
      documents,
      and(
        eq(documents.id, uploadIntakes.documentId),
        eq(documents.projectId, uploadIntakes.projectId),
      ),
    )
    .innerJoin(projects, eq(projects.id, uploadIntakes.projectId))
    .leftJoin(
      threads,
      and(
        eq(threads.id, uploadIntakes.ownerThreadId),
        eq(threads.projectId, uploadIntakes.projectId),
      ),
    )
    .where(
      and(
        eq(uploadIntakes.state, "finalized"),
        isNotNull(uploadIntakes.ownerThreadId),
        isNotNull(uploadIntakes.finalPath),
        isNotNull(uploadIntakes.fileType),
        or(isNull(threads.id), eq(threads.createdByUserId, uploadIntakes.actorUserId)),
        "ids" in selection
          ? inArray(uploadIntakes.documentId, ids as DocumentId[])
          : and(
              eq(uploadIntakes.projectId, selection.projectId),
              eq(uploadIntakes.ownerThreadId, selection.chatId),
              selection.path === undefined
                ? undefined
                : eq(uploadIntakes.finalPath, selection.path),
            ),
      ),
    )
    .orderBy(desc(uploadIntakes.updatedAt), desc(uploadIntakes.documentId));
}

export type ChatUploadRow = Awaited<ReturnType<typeof loadChatUploadRows>>[number];

export function chatUploadUri(chatRef: string | null, path: string) {
  return sourceAddress(
    "uploads",
    path,
    chatRef ? { kind: "chat", chatRef } : { kind: "contextual" },
  ).normalized;
}
