import { formatAddress, parseToolAddress } from "./address.js";
import {
  documentPathKey,
  type LinkAddress,
  type ResolvedDocumentHref,
  resolveDocumentHref,
  spellDocumentHref,
  splitDocumentHrefSuffix,
} from "./document-href.js";
import { parseLinkRef } from "./document-ref.js";
import type { DraftId } from "./ids.js";
import type { ResolvedContextOwner } from "./protocol/context-owner.js";

export type LinkView = { kind: "live" } | { kind: "draft"; draftId: string };

export interface LinkHolder {
  uri: string | null;
  projectId: string;
  view: LinkView;
}

export interface CatalogDocument {
  documentId: string;
  owner: ResolvedContextOwner;
  projectId: string | null;
  uri: string;
  unmounted?: { id: string; title: string; path: string };
  presence: "live" | "draft" | "deleted";
  draft?: { draftId: DraftId };
  readable: boolean;
  nameable: boolean;
}

export interface CatalogFolder {
  folderId: string;
  uri: string;
  readable: boolean;
  nameable: boolean;
}

export const UNREGISTERED_AHEAD = Symbol("unregistered ahead ref");

export interface LinkCatalog {
  document(documentId: string, viaSuccession?: true): CatalogDocument | null | undefined;
  successor?(documentId: string): string | null | undefined;
  folder(folderId: string): CatalogFolder | null | undefined;
  folderAt(uri: string): CatalogFolder | null | undefined;
  settlement(aheadId: string): string | null | typeof UNREGISTERED_AHEAD | undefined;
  documentAt(uri: string): CatalogDocument | null | undefined;
}

export type LinkResolution =
  | { kind: "document"; document: CatalogDocument; inDraft: boolean; settled?: true }
  | { kind: "folder"; folder: CatalogFolder }
  | { kind: "gone"; settled?: true; documentId?: string }
  | { kind: "ahead"; uri: string; suffix: string }
  | { kind: "address" }
  | { kind: "ask" }
  | { kind: "unknown" };

export function resolveStoredLinkAddress(
  link: { href: string },
  holderUri: string | null,
): ResolvedDocumentHref | null {
  return resolveDocumentHref(link.href, holderUri);
}

export function resolveStoredLink(
  link: { ref: string | null; href: string },
  address: ResolvedDocumentHref | null,
  catalog: LinkCatalog,
): LinkResolution {
  if (link.ref === null) {
    if (address?.kind !== "folder") return { kind: "address" };
    return resolveFolder(catalog.folderAt(address.uri));
  }
  const ref = parseLinkRef(link.ref);
  if (!ref) return { kind: "gone" };
  if (ref.kind === "doc") return resolveDocument(ref.documentId, catalog);
  if (ref.kind === "folder") return resolveFolder(catalog.folder(ref.folderId));

  const settled = catalog.settlement(ref.aheadId);
  if (settled === undefined) return { kind: "unknown" };
  if (typeof settled === "string") {
    const resolution = resolveDocument(settled, catalog);
    if (
      resolution.kind === "unknown" ||
      resolution.kind === "ask" ||
      (resolution.kind === "document" && resolution.document.documentId !== settled)
    )
      return resolution;
    return { ...resolution, settled: true };
  }

  const stored = address;
  if (stored?.kind !== "document") return { kind: "gone" };
  const parsed = parseToolAddress(stored.uri);
  if (settled === UNREGISTERED_AHEAD && ref.targetDocumentId) {
    const hinted = catalog.document(ref.targetDocumentId);
    if (hinted === undefined) return { kind: "unknown" };
    if (
      hinted &&
      nameableLive(hinted) &&
      parsed &&
      (hinted.projectId === null) === (parsed.mount.kind === "home")
    )
      return documentResolution(hinted);
  }
  const uri = parsed
    ? formatAddress({ ...parsed, path: documentPathKey(parsed.path) })
    : stored.uri;
  const occupant = catalog.documentAt(stored.uri);
  if (occupant === undefined) return { kind: "unknown" };
  if (occupant && nameableLive(occupant)) return documentResolution(occupant);
  return { kind: "ahead", uri, suffix: stored.suffix };
}

function resolveFolder(
  folder: CatalogFolder | null | undefined,
): Extract<LinkResolution, { kind: "folder" | "gone" | "unknown" }> {
  if (folder === undefined) return { kind: "unknown" };
  return folder?.readable && folder.nameable ? { kind: "folder", folder } : { kind: "gone" };
}

function resolveDocument(
  initialId: string,
  catalog: LinkCatalog,
): Extract<LinkResolution, { kind: "document" | "gone" | "ask" | "unknown" }> {
  let id = initialId;
  let seen: Set<string> | undefined;
  for (;;) {
    if (seen?.has(id)) return { kind: "gone", documentId: initialId };
    const document = catalog.document(id, seen ? true : undefined);
    if (document && nameableLive(document)) return documentResolution(document);
    if (document && document.presence !== "deleted") return { kind: "gone" };
    if (!catalog.successor) {
      if (document === undefined) return { kind: "unknown" };
      return document ? { kind: "gone", documentId: id } : { kind: "gone" };
    }
    const successor = catalog.successor(id);
    if (successor === undefined) return { kind: "ask" };
    if (successor === null) return { kind: "gone", documentId: initialId };
    seen ??= new Set();
    seen.add(id);
    id = successor;
  }
}

function nameableLive(document: CatalogDocument): boolean {
  return document.presence !== "deleted" && document.readable && document.nameable;
}

function documentResolution(
  document: CatalogDocument,
): Extract<LinkResolution, { kind: "document" }> {
  return { kind: "document", document, inDraft: document.presence === "draft" };
}

export type WrittenLinkClass =
  | { kind: "external" }
  | { kind: "contextual" }
  | { kind: "internal"; target: LinkAddress["kind"]; uri: string; suffix: string };

export function storedHref(address: LinkAddress, suffix: string): string {
  if (suffix && !/^[?#]/.test(suffix))
    throw new RangeError(`A stored href suffix starts with ? or #: ${suffix}`);
  return spellDocumentHref(null, address) + suffix;
}

export function classifyWrittenLink(href: string, holderUri: string | null): WrittenLinkClass {
  const resolved = resolveDocumentHref(href, holderUri);
  if (!resolved) return { kind: "external" };
  const target = parseToolAddress(resolved.uri);
  if (!target) return { kind: "external" };
  const holder = holderUri ? parseToolAddress(holderUri) : null;
  const { mount } = target;
  const contextual =
    (mount.kind === "scratch" && !mount.owner) ||
    (mount.kind === "uploads" && !mount.chatRef) ||
    ((mount.kind === "space" || mount.kind === "mount") && holder?.mount.kind === "home");
  return contextual
    ? { kind: "contextual" }
    : { kind: "internal", target: resolved.kind, uri: resolved.uri, suffix: resolved.suffix };
}

const SPACE_ROOT_HOLDER = "_";

export function classifyWrittenSource(src: string): WrittenLinkClass {
  const classified = classifyWrittenLink(src, SPACE_ROOT_HOLDER);
  const { path, suffix } = splitDocumentHrefSuffix(src);
  if (classified.kind === "internal" && classified.target === "folder") return { kind: "external" };
  if (classified.kind !== "external" || decodes(path)) return classified;
  const escaped = classifyWrittenLink(path.replaceAll("%", "%25") + suffix, SPACE_ROOT_HOLDER);
  return escaped.kind === "internal" && escaped.target === "folder"
    ? { kind: "external" }
    : escaped;
}

function decodes(path: string): boolean {
  try {
    decodeURIComponent(path);
    return true;
  } catch {
    return false;
  }
}

export interface SpelledHref {
  href: string;
  address: string | null;
}

export function spellStoredLink(
  link: { ref: string | null; href: string },
  holder: LinkHolder,
  resolution: LinkResolution,
  grammar: "holder" | "space-root",
): SpelledHref {
  const base = grammar === "holder" ? holder.uri : SPACE_ROOT_HOLDER;
  switch (resolution.kind) {
    case "document":
      return {
        href:
          (resolution.document.unmounted
            ? resolution.document.uri
            : spellDocumentHref(base, { kind: "document", uri: resolution.document.uri })) +
          splitDocumentHrefSuffix(link.href).suffix,
        address: resolution.document.uri,
      };
    case "folder":
      return {
        href:
          spellDocumentHref(base, { kind: "folder", uri: resolution.folder.uri }) +
          splitDocumentHrefSuffix(link.href).suffix,
        address: resolution.folder.uri,
      };
    case "ahead":
      return {
        href:
          spellDocumentHref(base, { kind: "document", uri: resolution.uri }) + resolution.suffix,
        address: resolution.uri,
      };
    case "gone":
    case "unknown":
    case "ask":
      return {
        href: link.href,
        address: link.ref === null ? null : (resolveDocumentHref(link.href, base)?.uri ?? null),
      };
    case "address":
      return { href: link.href, address: null };
  }
}
