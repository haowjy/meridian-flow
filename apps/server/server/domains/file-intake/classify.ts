import type { FileKind, Filetype, TextEncodingName } from "@meridian/contracts/protocol";
import { fileKindOf, splitExtension, textEncodingOf } from "@meridian/contracts/protocol";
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

export type ClassifiedUpload = {
  kind: FileKind["kind"];
  name: string;
  extension: string;
  fileType: Filetype;
  mimeType: string;
  sniffed: string | null;
  keptAsFile: boolean;
  /** Set when `bytes` was provided and decoded as text. */
  encoding?: TextEncodingName;
  /** True when `fileKindOf` refused the name (e.g. `data.json.md`). */
  invalidName?: true;
};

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
}): Promise<ClassifiedUpload> {
  const { bytes } = input;
  const sniffed = bytes ? await sniffMime(bytes) : null;
  const literal = splitExtension(input.filename.trim());
  // ZIP-based OOXML archives whose word/ entry starts past the 8 KiB head sample sniff as zip.
  if (sniffed === "application/zip" && /\.docx$/i.test(input.filename)) {
    return {
      kind: "stored",
      ...literal,
      fileType: "docx",
      mimeType: DOCX_MIME_TYPE,
      sniffed,
      keptAsFile: false,
    };
  }
  if (
    (sniffed === "application/zip" || sniffed === EPUB_MIME_TYPE) &&
    /\.epub$/i.test(input.filename)
  ) {
    return {
      kind: "stored",
      ...literal,
      fileType: "binary",
      mimeType: EPUB_MIME_TYPE,
      sniffed,
      keptAsFile: false,
    };
  }
  const declared = normalizeMime(input.mimeType);
  const sizeBytes = input.sizeBytes ?? bytes?.byteLength ?? 0;
  const encoding = bytes
    ? textEncodingOf(bytes, { head: sizeBytes > bytes.byteLength })
    : undefined;
  // A declared type decides nothing over text bytes; over other bytes it names the stored file.
  const declaredHint =
    declared !== "application/octet-stream" &&
    (!bytes || (encoding === null && !isTextLikeMime(declared)))
      ? declared
      : undefined;
  const hintMime = sniffed ?? declaredHint;
  const address = { mount: { kind: "space" as const }, path: input.filename };
  const result = fileKindOf({
    address,
    arrival: "upload",
    ...(bytes ? { bytes, sizeBytes } : {}),
    ...(hintMime ? { mimeType: hintMime } : {}),
  });
  if (!result.ok) {
    return {
      kind: "stored",
      ...literal,
      fileType: "binary",
      mimeType: sniffed ?? declared,
      sniffed,
      keptAsFile: true,
      invalidName: true,
    };
  }
  const value = result.value;
  const keptAsFile =
    bytes !== undefined &&
    value.kind === "stored" &&
    (() => {
      const byName = fileKindOf({ address, arrival: "upload" });
      return byName.ok && byName.value.kind !== "stored";
    })();
  return {
    kind: value.kind,
    name: value.name,
    extension: value.extension,
    fileType: value.filetype,
    mimeType: value.kind === "stored" ? value.mimeType : (sniffed ?? declared),
    sniffed,
    keptAsFile,
    ...(encoding ? { encoding } : {}),
  };
}
