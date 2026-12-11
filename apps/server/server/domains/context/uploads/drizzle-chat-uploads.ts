import { type ChatUploadsResult, classifyFiletype } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { chatUploadUri, loadChatUploadRows } from "../../tree/index.js";

export interface ChatUploads {
  byDocumentId(
    documentId: string,
  ): Promise<Awaited<ReturnType<typeof loadChatUploadRows>>[number] | null>;
  list(projectId: string, chatId: string, viewerUserId: string): Promise<ChatUploadsResult>;
}

export function createDrizzleChatUploads(db: Database): ChatUploads {
  return {
    async byDocumentId(documentId) {
      const [row] = await loadChatUploadRows(db, { ids: [documentId] });
      return row && !row.hidden && !row.contentPurgedAt && !row.projectDeletedAt ? row : null;
    },
    async list(projectId, chatId, viewerUserId) {
      const rows = await loadChatUploadRows(db, { projectId, chatId });
      return {
        uploads: rows
          .filter(
            (row) =>
              !row.hidden &&
              !row.contentPurgedAt &&
              !row.projectDeletedAt &&
              (row.visibility === "space" || row.createdByUserId === viewerUserId),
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
