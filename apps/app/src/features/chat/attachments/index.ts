export { isUploadUri } from "@/client/chat-submissions/composer-document";
export { ComposerAttachmentTray, SentAttachmentTray } from "./AttachmentTrays";
export {
  type AttachmentTileItem,
  attachmentHoverProps,
  attachmentKeyForDocument,
  classifyAttachmentMedia,
  isFileAttachmentUri,
  setLinkedHover,
  uploadNameFromUri,
} from "./attachment-model";
export {
  getLocalUploadPreview,
  registerLocalUploadPreview,
  useUploadThumbnailUrl,
} from "./upload-preview-cache";
