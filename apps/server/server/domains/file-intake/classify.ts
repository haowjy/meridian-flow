import type { Filetype } from "@meridian/contracts/protocol";
import {
  classifyFiletype,
  documentFileTypeFor,
  filenameForBinary,
  filetypeForKnownMimeType,
  filetypeForKnownPath,
  parseDocumentFilename,
  registeredExtensionForFiletype,
} from "@meridian/contracts/protocol";
import { isTextLikeMime, normalizeMime, sniffMime } from "./mime.js";

export function normalizeFilename(filename: string): string {
  const basename = filename.split(/[\\/]/).pop()?.normalize("NFKC").trim() || "upload";
  const safe = [...basename]
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint > 31 && codePoint !== 127;
    })
    .join("")
    .replace(/^@+/, "")
    .trim();
  return !safe || safe === "." || safe === ".." ? "upload" : safe;
}

const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EPUB_MIME_TYPE = "application/epub+zip";

export async function classifyUpload(input: {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
}) {
  const sniffed = await sniffMime(input.bytes);
  // ZIP-based OOXML archives whose word/ entry starts past the 8 KiB head sample sniff as zip.
  if (sniffed === "application/zip" && filetypeForKnownPath(input.filename) === "docx") {
    return { fileType: "docx" as Filetype, mimeType: DOCX_MIME_TYPE, sniffed };
  }
  if (
    (sniffed === "application/zip" || sniffed === EPUB_MIME_TYPE) &&
    /\.epub$/i.test(input.filename)
  ) {
    return { fileType: "binary" as Filetype, mimeType: EPUB_MIME_TYPE, sniffed };
  }
  const mimeType = sniffed ?? normalizeMime(input.mimeType);
  const fileType = classifyUploadType(mimeType, sniffed ? null : input.filename, input.bytes);
  return { fileType, mimeType, sniffed };
}

function classifyUploadType(mime: string, filename: string | null, bytes: Uint8Array): Filetype {
  const byMime = filetypeForKnownMimeType(mime);
  const byPath = filename === null ? null : filetypeForKnownPath(filename);
  const textLike =
    isTextLikeMime(mime) || (!bytes.includes(0) && mime === "application/octet-stream");
  if (textLike) {
    const candidate = byPath ?? byMime ?? "text";
    const classification = classifyFiletype(candidate);
    if (classification.kind === "tracked")
      return candidate === "text" && byPath === null ? "markdown" : candidate;
    return classification.kind === "unknown" ? "text" : classification.fileType;
  }
  const candidate = byMime ?? byPath;
  if (candidate) {
    const classification = classifyFiletype(candidate);
    if (classification.kind === "binary" || classification.kind === "custom") {
      return classification.fileType;
    }
  }
  return documentFileTypeFor({ filetype: null, mimeType: mime }) ?? "binary";
}

export const TRACKED_TEXT_PERFORMANCE_FENCE_BYTES = 5 * 1024 * 1024;

export function intakeFilename(filename: string, fileType: Filetype, mimeType: string) {
  const tracked = classifyFiletype(fileType).kind === "tracked";
  const parsed = parseDocumentFilename(filename, {
    sourceExtension: tracked ? (registeredExtensionForFiletype(fileType) ?? undefined) : undefined,
  });
  return parsed.ok && !tracked
    ? { ok: true as const, value: filenameForBinary(parsed.value, fileType, mimeType) }
    : parsed;
}
