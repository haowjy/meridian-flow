import type { Filetype } from "@meridian/contracts/protocol";
import {
  classifyFiletype,
  fileKindOf,
  filenameForBinary,
  parseDocumentFilename,
  splitExtension,
  textEncodingOf,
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

/**
 * What an uploaded file becomes, through `fileKindOf`. `keptAsFile`: its name made it a document,
 * but its bytes (or its size) made it a stored file. Without `bytes`, the name and the declared
 * MIME type decide.
 */
export async function classifyUpload(input: {
  filename: string;
  mimeType: string;
  bytes?: Uint8Array;
  /** The whole file's size, when `bytes` is only its head. */
  sizeBytes?: number;
}): Promise<{ fileType: Filetype; mimeType: string; sniffed: string | null; keptAsFile: boolean }> {
  const { bytes } = input;
  const sniffed = bytes ? await sniffMime(bytes) : null;
  // ZIP-based OOXML archives whose word/ entry starts past the 8 KiB head sample sniff as zip.
  if (sniffed === "application/zip" && /\.docx$/i.test(input.filename)) {
    return { fileType: "docx", mimeType: DOCX_MIME_TYPE, sniffed, keptAsFile: false };
  }
  if (
    (sniffed === "application/zip" || sniffed === EPUB_MIME_TYPE) &&
    /\.epub$/i.test(input.filename)
  ) {
    return { fileType: "binary", mimeType: EPUB_MIME_TYPE, sniffed, keptAsFile: false };
  }
  const declared = normalizeMime(input.mimeType);
  const sizeBytes = input.sizeBytes ?? bytes?.byteLength ?? 0;
  // A declared type decides nothing over text bytes; over other bytes it names the stored file.
  const declaredHint =
    declared !== "application/octet-stream" &&
    (!bytes ||
      (textEncodingOf(bytes, { head: sizeBytes > bytes.byteLength }) === null &&
        !isTextLikeMime(declared)))
      ? declared
      : undefined;
  const hintMime = sniffed ?? declaredHint;
  const address = { mount: { kind: "space" as const }, path: input.filename };
  const kind = fileKindOf({
    address,
    arrival: "upload",
    ...(bytes ? { bytes, sizeBytes } : {}),
    ...(hintMime ? { mimeType: hintMime } : {}),
  });
  if (!kind.ok) {
    return { fileType: "binary", mimeType: sniffed ?? declared, sniffed, keptAsFile: false };
  }
  const byName = bytes ? fileKindOf({ address, arrival: "upload" }) : kind;
  return {
    fileType: kind.value.filetype,
    mimeType: kind.value.kind === "stored" ? kind.value.mimeType : (sniffed ?? declared),
    sniffed,
    keptAsFile: kind.value.kind === "stored" && byName.ok && byName.value.kind !== "stored",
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
