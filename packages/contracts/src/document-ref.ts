import { formatAddress, isAddressRoot, parseToolAddress } from "./address.js";
import { typedDocumentPath } from "./document-href.js";
import type { FolderId } from "./ids.js";
import { parseRequestId } from "./request-id.js";

export type DocumentRef = `doc:${string}`;
export type FolderRef = `folder:${string}`;
export type AheadRef = `ahead:${string}`;
export type LinkRef = DocumentRef | FolderRef | AheadRef;

export type ParsedLinkRef =
  | { kind: "doc"; documentId: string }
  | { kind: "folder"; folderId: FolderId }
  | { kind: "ahead"; aheadId: string; targetDocumentId?: string };

const REF = /^(doc|folder|ahead):([^:]*)(?::([^:]*))?$/;

// ParseLinkRef is the untrusted-ref boundary; ids must be canonical UUIDs normalized to lowercase
export function parseLinkRef(value: unknown): ParsedLinkRef | null {
  if (typeof value !== "string") return null;
  const match = REF.exec(value);
  const id = match ? parseRequestId(match[2]) : null;
  if (!match || !id) return null;
  if (match[3] !== undefined) {
    const targetDocumentId = parseRequestId(match[3]);
    return match[1] === "ahead" && targetDocumentId
      ? { kind: "ahead", aheadId: id, targetDocumentId }
      : null;
  }
  if (match[1] === "doc") return { kind: "doc", documentId: id };
  if (match[1] === "folder") return { kind: "folder", folderId: id };
  return { kind: "ahead", aheadId: id };
}

export function storedLinkRef(value: unknown): string | null {
  return value === null || value === undefined || value === "" ? null : String(value);
}

export function documentRef(documentId: string): DocumentRef {
  const parsed = parseLinkRef(`doc:${documentId}`);
  if (parsed?.kind !== "doc") throw new RangeError(`Invalid document id for a ref: ${documentId}`);
  return `doc:${parsed.documentId}`;
}

export function folderRef(folderId: FolderId): FolderRef {
  const parsed = parseLinkRef(`folder:${folderId}`);
  if (parsed?.kind !== "folder") throw new RangeError(`Invalid folder id for a ref: ${folderId}`);
  return `folder:${parsed.folderId}`;
}

export function mintAheadRef(): AheadRef {
  return `ahead:${crypto.randomUUID()}`;
}

export function aheadRefWithTarget(ref: AheadRef, documentId: string): AheadRef {
  return `${ref}:${documentRef(documentId).slice("doc:".length)}`;
}

export function isAheadFilename(filename: string): boolean {
  return !filename.includes("/") && /[^.\s]/u.test(filename) && filename === filename.trim();
}

export function aheadAddress(uri: string, kind: "link" | "source"): string | null {
  const parsed = parseToolAddress(uri);
  if (!parsed || isAddressRoot(parsed)) return null;
  const filename = parsed.path.slice(parsed.path.lastIndexOf("/") + 1).trim();
  if (kind === "source" && !/^[^/]*[^/.][^/]*\.[^/.]+$/.test(filename)) return null;
  if (!isAheadFilename(filename)) return null;
  const path = typedDocumentPath(parsed.path.slice(0, parsed.path.lastIndexOf("/") + 1) + filename);
  return formatAddress({ ...parsed, path });
}
