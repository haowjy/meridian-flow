import type { Filetype } from "@meridian/contracts/protocol";
import {
  classifyFiletype,
  fileKindOf,
  filenameForBinary,
  isTextBytes,
  parseDocumentFilename,
  splitExtension,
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
  if (sniffed === "application/zip" && /\.docx$/i.test(input.filename)) {
    return { fileType: "docx" as Filetype, mimeType: DOCX_MIME_TYPE, sniffed };
  }
  if (
    (sniffed === "application/zip" || sniffed === EPUB_MIME_TYPE) &&
    /\.epub$/i.test(input.filename)
  ) {
    return { fileType: "binary" as Filetype, mimeType: EPUB_MIME_TYPE, sniffed };
  }
  const declared = normalizeMime(input.mimeType);
  const hintMime =
    sniffed ??
    (declared !== "application/octet-stream" &&
    (isTextBytes(input.bytes) || !isTextLikeMime(declared))
      ? declared
      : undefined);
  const kind = fileKindOf({
    address: { mount: { kind: "space" }, path: input.filename },
    arrival: "upload",
    bytes: input.bytes,
    ...(hintMime ? { mimeType: hintMime } : {}),
  });
  if (!kind.ok) {
    return { fileType: "binary" as Filetype, mimeType: sniffed ?? declared, sniffed };
  }
  return {
    fileType: kind.value.filetype,
    mimeType: kind.value.kind === "stored" ? kind.value.mimeType : (sniffed ?? declared),
    sniffed,
  };
}

export function intakeFilename(filename: string, fileType: Filetype, mimeType: string) {
  if (classifyFiletype(fileType).kind === "tracked") {
    const kind = fileKindOf({
      address: { mount: { kind: "space" }, path: filename },
      arrival: "upload",
      mimeType,
    });
    if (!kind.ok) return kind;
    return {
      ok: true as const,
      value: {
        name: kind.value.name,
        extension: kind.value.extension,
        filetype: kind.value.filetype,
      },
    };
  }
  const parsed = parseDocumentFilename(filename);
  if (!parsed.ok) return parsed;
  const bin = filenameForBinary({ ...parsed.value, filetype: fileType }, fileType, mimeType);
  return {
    ok: true as const,
    value: bin.extension === "" ? { ...bin, ...splitExtension(filename.trim()) } : bin,
  };
}
