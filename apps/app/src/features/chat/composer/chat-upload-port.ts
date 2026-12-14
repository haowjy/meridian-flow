import {
  getContextUploadStatus,
  startContextUpload,
  uploadContextFile,
} from "@/client/api/context-upload-api";
import type { ComposerUploadPort } from "./Composer";

export const chatUploadPort: ComposerUploadPort = {
  reserve: async ({ file, intakeId, scope }) =>
    (
      await startContextUpload({
        projectId: scope.projectId,
        scheme: "uploads",
        query: { chatId: scope.chatId },
        intakeId,
        file,
      })
    ).name,
  intake: ({ file, intakeId, scope, signal, onProgress }) =>
    uploadContextFile({
      projectId: scope.projectId,
      scheme: "uploads",
      query: { chatId: scope.chatId },
      intakeId,
      file,
      signal,
      onProgress,
    }),
  checkStatus: ({ projectId, intakeId, signal }) =>
    getContextUploadStatus({ projectId, intakeId, signal }),
};
