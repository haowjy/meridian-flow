import { type ChatUploadsResult, classifyFiletype } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documents, uploadIntakes } from "@meridian/database/schema";
import { and, eq, inArray } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { readSpaceRole } from "../../../shared/space-membership.js";
import { canViewChat } from "../../../shared/space-visibility.js";
import { chatUploadUri, loadChatUploadRows } from "../../tree/index.js";
import { siblingIntakeId } from "./converted-siblings.js";

export interface ConvertedSiblingRef {
  documentId: string;
  uri: string;
  path: string;
}

export interface ConvertedSiblings {
  markdown: ConvertedSiblingRef | null;
  comments: ConvertedSiblingRef | null;
}

export interface ChatUploads {
  byDocumentId(
    documentId: string,
  ): Promise<Awaited<ReturnType<typeof loadChatUploadRows>>[number] | null>;
  convertedSiblings(documentId: string): Promise<ConvertedSiblings | null>;
  list(projectId: string, chatId: string, viewerUserId: string): Promise<ChatUploadsResult>;
}

export function createDrizzleChatUploads(db: Database): ChatUploads {
  return {
    async byDocumentId(documentId) {
      const [row] = await loadChatUploadRows(db, { ids: [documentId] });
      return row && !row.hidden && !row.contentPurgedAt && !row.projectDeletedAt ? row : null;
    },
    async convertedSiblings(documentId) {
      const [primary] = await loadChatUploadRows(db, { ids: [documentId] });
      if (!primary || primary.hidden || primary.contentPurgedAt || primary.projectDeletedAt) {
        return null;
      }
      const mdIntakeId = siblingIntakeId(primary.intakeId, "md");
      const commentsIntakeId = siblingIntakeId(primary.intakeId, "comments");
      const rows = await currentDrizzleDb(db)
        .select({
          intakeId: uploadIntakes.intakeId,
          documentId: uploadIntakes.documentId,
          path: uploadIntakes.finalPath,
          contentPurgedAt: documents.contentPurgedAt,
        })
        .from(uploadIntakes)
        .innerJoin(
          documents,
          and(
            eq(documents.id, uploadIntakes.documentId),
            eq(documents.projectId, uploadIntakes.projectId),
          ),
        )
        .where(
          and(
            eq(uploadIntakes.projectId, primary.projectId as never),
            eq(uploadIntakes.ownerThreadId, primary.chatId as never),
            eq(uploadIntakes.state, "finalized"),
            inArray(uploadIntakes.intakeId, [mdIntakeId, commentsIntakeId]),
          ),
        );
      const refFor = (intakeId: string): ConvertedSiblingRef | null => {
        const match = rows.find(
          (row) => row.intakeId === intakeId && row.path && !row.contentPurgedAt,
        );
        return match?.path
          ? {
              documentId: match.documentId,
              path: match.path,
              uri: chatUploadUri(primary.chatRef, match.path),
            }
          : null;
      };
      const markdown = refFor(mdIntakeId);
      const comments = refFor(commentsIntakeId);
      return markdown || comments ? { markdown, comments } : null;
    },
    async list(projectId, chatId, viewerUserId) {
      const [role, rows] = await Promise.all([
        readSpaceRole(db, projectId, viewerUserId),
        loadChatUploadRows(db, { projectId, chatId }),
      ]);
      return {
        uploads: rows
          .filter(
            (row) =>
              !row.hidden &&
              !row.contentPurgedAt &&
              !row.projectDeletedAt &&
              canViewChat({ role, userId: viewerUserId }, row),
          )
          .map((row) => ({
            documentId: row.documentId,
            attachedAt: row.attachedAt.toISOString(),
            name: row.path,
            fileType: row.filetype,
            editable: classifyFiletype(row.filetype).kind === "tracked",
            uri: chatUploadUri(row.chatRef, row.path),
            chatRef: row.chatRef,
          })),
      };
    },
  };
}
