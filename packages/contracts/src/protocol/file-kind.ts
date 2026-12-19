import type { AddressParts } from "../address.js";
import { agentsLocationOf } from "../agents/location.js";
import { proseName, splitExtension } from "./document-filename.js";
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

/** `name`: the whole stored name, extension included. */
export type FileKind =
  | { kind: "prose"; name: string; filetype: Filetype }
  | { kind: "text"; name: string; filetype: Filetype }
  | {
      kind: "stored";
      name: string;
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
 * The one rule for what a new Space file is, and its stored name. Its kind is decided here once,
 * at creation, and stored on the node; a rename or a later write never converts it. Only a caller
 * with no node at the address yet asks.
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
}): FileKindResult {
  const { address, arrival, bytes } = input;
  const leaf = readSegment(address.path.slice(address.path.lastIndexOf("/") + 1)).name.trim();
  if (!leaf || leaf === "." || leaf === "..")
    return {
      ok: false,
      error: { code: "invalid_name", message: "A document name must have a nonempty stem" },
    };
  const extension = splitExtension(leaf).extension.toLowerCase();
  const storedMime = storedExtensionMime(extension);

  if (bytes) {
    const size = input.sizeBytes ?? bytes.byteLength;
    const encoding = textEncodingOf(bytes, { head: size > bytes.byteLength });
    // A program's text file round-trips byte for byte, which only UTF-8 text can.
    if (encoding === null || (arrival === "program" && encoding !== "utf-8"))
      return stored(leaf, input.mimeType ?? storedMime ?? undefined);
  }

  const slash = address.path.lastIndexOf("/");
  const dir = slash === -1 ? "" : address.path.slice(0, slash + 1);
  const spaceOrHome: AddressParts =
    address.mount.kind === "mount" ? { mount: { kind: "space" }, path: address.path } : address;
  const homeConfig =
    address.mount.kind === "home" && dir === ".meridian/" && leaf === "config.toml";
  const agentsFile = homeConfig || (agentsLocationOf(spaceOrHome)?.path ?? "") !== "";
  if (storedMime) return stored(leaf, input.mimeType ?? storedMime);
  // Agent package files and home config stay tracked whatever their size or declared type.
  if (agentsFile) return tracked(leaf, extension === "md" ? "markdown" : "source");

  const named = filetypeForExtension(extension);
  if ((bytes || named === null) && isStoredMime(input.mimeType))
    return stored(leaf, input.mimeType);
  if (bytes && (input.sizeBytes ?? bytes.byteLength) > TRACKED_TEXT_LIMIT_BYTES)
    return stored(leaf, input.mimeType ?? "text/plain");

  if (named === "markdown") return tracked(leaf, "markdown");
  // Writers bring manuscripts as `.txt` and `.markdown`; an upload converts them to a chapter.
  if (arrival === "upload" && UPLOAD_PROSE.has(extension))
    return tracked(proseName(splitExtension(leaf).name), "markdown");
  if (named !== null) return tracked(leaf, named);
  // A typed title may hold dots (`Ch.1`); a program's or an upload's name is a file name.
  return arrival === "typed" ? tracked(proseName(leaf), "markdown") : tracked(leaf, "source");
}

const UPLOAD_PROSE: ReadonlySet<string> = new Set(["markdown", "mdx", "txt"]);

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

function tracked(name: string, filetype: Filetype): FileKindResult {
  const classification = classifyFiletype(filetype);
  const kind =
    classification.kind === "tracked" && classification.schemaType === "code" ? "text" : "prose";
  return { ok: true, value: { kind, name, filetype } };
}

function stored(name: string, mimeType: string | undefined): FileKindResult {
  const mime = mimeType ?? "application/octet-stream";
  const filetype = filetypeForStoredFile(mime);
  return {
    ok: true,
    value: {
      kind: "stored",
      name,
      filetype,
      fileType: documentFileTypeFor({ filetype, mimeType: mime }) ?? "binary",
      mimeType: mime,
    },
  };
}
