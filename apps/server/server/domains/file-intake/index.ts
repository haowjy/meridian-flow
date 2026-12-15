export {
  classifyUpload,
  intakeFilename,
  normalizeFilename,
  TRACKED_TEXT_PERFORMANCE_FENCE_BYTES,
} from "./classify.js";
export {
  type ConvertDocxOptions,
  type ConvertedDocx,
  convertDocx,
  type DocxComment,
  type ExtractedImage,
  type TrackedChangeSummary,
  threadDocxComments,
} from "./docx/index.js";
export type { ConvertEpubOptions, ConvertedEpub, EpubNode } from "./epub/types.js";
export { createHtmlToMarkdown } from "./html-markdown.js";
export {
  type ImageDimensions,
  type ImagePreviewFailureReason,
  inspectImageHead,
  measureImageDimensions,
  PREVIEW_SOURCE_MAX_BYTES,
  type SavedImagePreview,
  saveImagePreview,
} from "./image-preview.js";
export {
  decodeText,
  ingestStoredObject,
} from "./ingest.js";
export { normalizeMime, sniffMime } from "./mime.js";
export { isPdfHeadReadable, PDF_HEAD_CHECK_BYTES } from "./pdf-check.js";
export { convertEpub } from "./text/convert.js";
export { CONVERSION_LIMITS } from "./text/limits.js";
