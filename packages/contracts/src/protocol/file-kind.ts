import type { AddressParts } from "../address.js";
import { agentsLocationOf } from "../agents/location.js";
import {
  type DocumentFilenameResult,
  packageDocumentFilename,
  parseDocumentFilename,
  splitExtension,
} from "./document-filename.js";
import { readSegment } from "./entry-segment.js";
import {
  classifyFiletype,
  documentFileTypeFor,
  type Filetype,
  filetypeForExtension,
  filetypeForKnownMimeType,
  filetypeForStoredFile,
  storedExtensionMime,
} from "./filetype.js";
import type { DocumentFileType } from "./http-types.js";

/**
 * How a new file's content reached Flow. `typed`: a name the writer or the model typed (titles
 * may hold dots, `Ch.1`). `upload`: a file the writer handed Flow. `program`: bytes a program
 * wrote (the sandbox, mini-bash).
 */
export type FileArrival = "typed" | "upload" | "program";

export type FileKind =
  | { kind: "prose"; name: string; extension: string; filetype: Filetype }
  | { kind: "text"; name: string; extension: string; filetype: Filetype }
  | {
      kind: "stored";
      name: string;
      extension: string;
      filetype: Filetype;
      fileType: DocumentFileType;
      mimeType: string;
    };

export type FileKindResult =
  | { ok: true; value: FileKind }
  | { ok: false; error: { code: "invalid_name"; message: string } };

/** Text larger than this is kept as a stored file; tracked text that large is too slow to edit. */
export const TRACKED_TEXT_LIMIT_BYTES = 5 * 1024 * 1024;

const SNIFF_BYTES = 8 * 1024;

export type TextEncodingName = "utf-8" | "utf-16le" | "utf-16be";

/**
 * The encoding these bytes are text in, or null when they aren't text. A byte-order mark names
 * the encoding; without one the bytes must hold no NUL in their first 8 KiB and be valid UTF-8.
 * `head`: the bytes are the start of a longer file, so a character cut at the end still counts.
 */
export function textEncodingOf(
  bytes: Uint8Array,
  options: { head?: boolean } = {},
): TextEncodingName | null {
  const encoding: TextEncodingName =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  if (encoding === "utf-8") {
    const sniffed = Math.min(bytes.byteLength, SNIFF_BYTES);
    for (let i = 0; i < sniffed; i += 1) if (bytes[i] === 0) return null;
  }
  try {
    new TextDecoder(encoding, { fatal: true }).decode(bytes, { stream: options.head === true });
    return encoding;
  } catch {
    return null;
  }
}

/**
 * The one rule for what a new Space file is. Its kind is decided here once, at creation, and
 * stored on the node; a rename or a later write never converts it.
 */
export function fileKindOf(input: {
  address: AddressParts;
  arrival: FileArrival;
  /** The content, or its head when `sizeBytes` says the file is longer. */
  bytes?: Uint8Array;
  /** The whole file's size, when `bytes` is only its head. */
  sizeBytes?: number;
  /**
   * With bytes, the MIME type sniffed from their signature; without, the declared one. A declared
   * type never beats a registered extension.
   */
  mimeType?: string;
  /** For a typed name with no registered extension: the extension of the file it came from. */
  sourceExtension?: string;
}): FileKindResult {
  const { address, arrival, bytes } = input;
  const leaf = readSegment(address.path.slice(address.path.lastIndexOf("/") + 1)).name.trim();
  const literal = splitExtension(leaf);
  const extension = literal.extension.toLowerCase();
  const storedMime = storedExtensionMime(extension);

  if (bytes) {
    const size = input.sizeBytes ?? bytes.byteLength;
    const encoding = textEncodingOf(bytes, { head: size > bytes.byteLength });
    // A program's text file round-trips byte for byte, which only UTF-8 text can.
    if (encoding === null || (arrival === "program" && encoding !== "utf-8"))
      return stored(literal, input.mimeType ?? storedMime ?? undefined);
  }

  const slash = address.path.lastIndexOf("/");
  const dir = slash === -1 ? "" : address.path.slice(0, slash + 1);
  const spaceOrHome: AddressParts =
    address.mount.kind === "mount" ? { mount: { kind: "space" }, path: address.path } : address;
  if (spaceOrHome.mount.kind === "space" && dir === "" && leaf === "AGENTS.md")
    return tracked(packageDocumentFilename(leaf));
  if (address.mount.kind === "home" && dir === ".meridian/" && leaf === "config.toml")
    return tracked(literalSource(leaf));
  if (storedMime) return stored(literal, input.mimeType ?? storedMime);
  const location = agentsLocationOf(spaceOrHome);
  if (location && location.path !== "") return tracked(packageDocumentFilename(leaf));

  const named = filetypeForExtension(extension);
  if ((bytes || named === null) && isStoredMime(input.mimeType))
    return stored(literal, input.mimeType);
  if (bytes && (input.sizeBytes ?? bytes.byteLength) > TRACKED_TEXT_LIMIT_BYTES)
    return stored(literal, input.mimeType ?? "text/plain");

  if (arrival !== "typed" && named === null) return tracked(literalSource(leaf));
  if (arrival === "program") {
    // On disk only `.md` spells prose, and a program's file is never refused for its name.
    if (named === "markdown" && extension !== "md") return tracked(literalSource(leaf));
    const parsed = parseDocumentFilename(leaf);
    return tracked(parsed.ok ? parsed : literalSource(leaf));
  }
  return tracked(
    parseDocumentFilename(
      leaf,
      input.sourceExtension === undefined ? {} : { sourceExtension: input.sourceExtension },
    ),
  );
}

function isStoredMime(mimeType: string | undefined): boolean {
  if (!mimeType) return false;
  const clean = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!clean || clean === "application/octet-stream") return false;
  const known = filetypeForKnownMimeType(clean);
  if (known !== null) return classifyFiletype(known).kind !== "tracked";
  if (
    clean.startsWith("text/") ||
    clean.endsWith("+json") ||
    clean.endsWith("+xml") ||
    clean === "application/markdown"
  )
    return false;
  return true;
}

function literalSource(leaf: string): DocumentFilenameResult {
  if (!leaf || leaf === "." || leaf === "..")
    return {
      ok: false,
      error: { code: "invalid_name", message: "A document name must have a nonempty stem" },
    };
  return { ok: true, value: { ...splitExtension(leaf), filetype: "source" } };
}

function tracked(parsed: DocumentFilenameResult): FileKindResult {
  if (!parsed.ok) return parsed;
  const { name, extension, filetype } = parsed.value;
  const classification = classifyFiletype(filetype);
  const kind =
    classification.kind === "tracked" && classification.schemaType === "code" ? "text" : "prose";
  return { ok: true, value: { kind, name, extension, filetype } };
}

function stored(
  literal: { name: string; extension: string },
  mimeType: string | undefined,
): FileKindResult {
  const mime = mimeType ?? "application/octet-stream";
  const filetype = filetypeForStoredFile(mime);
  return {
    ok: true,
    value: {
      kind: "stored",
      ...literal,
      filetype,
      fileType: documentFileTypeFor({ filetype, mimeType: mime }) ?? "binary",
      mimeType: mime,
    },
  };
}

/** The name part of `fileKindOf`: what a new file at this address would be called and typed. */
export function documentFilenameAt(
  address: AddressParts,
  options: { sourceExtension?: string; arrival?: FileArrival } = {},
): DocumentFilenameResult {
  const kind = fileKindOf({
    address,
    arrival: options.arrival ?? "typed",
    ...(options.sourceExtension === undefined ? {} : { sourceExtension: options.sourceExtension }),
  });
  if (!kind.ok) return kind;
  const { name, extension, filetype } = kind.value;
  return { ok: true, value: { name, extension, filetype } };
}
