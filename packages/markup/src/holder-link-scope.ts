import {
  type AheadRef,
  aheadAddress,
  aheadRefWithTarget,
  type CatalogDocument,
  type CatalogFolder,
  classifyWrittenLink,
  classifyWrittenSource,
  type DocumentRef,
  documentRef,
  type FolderRef,
  folderRef,
  formatAddress,
  type LinkCatalog,
  type LinkHolder,
  type LinkResolution,
  mintAheadRef,
  parseLinkRef,
  parseToolAddress,
  type ResolvedDocumentHref,
  resolveDocumentHref,
  resolveStoredLink,
  resolveStoredLinkAddress,
  type SpelledHref,
  spellStoredLink,
  storedHref,
  type WrittenLinkClass,
} from "@meridian/contracts";
import type { Node as PMNode } from "prosemirror-model";

import { occurrenceIdentity, walkLinkOccurrences } from "./link-occurrences.js";
import type { DocumentLinkScope } from "./types.js";

export interface HolderLinkScope extends DocumentLinkScope {
  readonly holder: LinkHolder;
  resolve(
    link: { ref: string | null; href: string },
    address?: ResolvedDocumentHref | null,
  ): LinkResolution;
  documentFor(uri: string): CatalogDocument | null;
  folderFor(uri: string): CatalogFolder | null;
  assetFor(spacePath: string): string | null;
  isLive(link: { ref: string; href: string }): boolean;
}

export type AssetAddress =
  | { kind: "path"; path: string }
  | { kind: "last"; uri: string; unmounted?: true };

export interface HolderCatalog extends LinkCatalog {
  documentFor(uri: string): CatalogDocument | null | undefined;
  assetAddress(assetDocumentId: string): AssetAddress | null | undefined;
  assetFor(spaceUri: string): string | null | undefined;
}

const ASSET_PREFIX = "asset:";

export const UNSPELLED_UPLOAD: SpelledHref = Object.freeze({ href: "", address: null });

export function createHolderLinkScope(
  holder: LinkHolder,
  catalog: HolderCatalog,
  onMiss: (what: string) => void = () => {},
): HolderLinkScope {
  const resolve = (
    link: { ref: string | null; href: string },
    address = resolveStoredLinkAddress(link, holder.uri),
  ): LinkResolution => {
    const resolution = resolveStoredLink(link, address, catalog);
    if (resolution.kind === "unknown") onMiss(link.ref ?? link.href);
    return resolution;
  };
  return {
    holder,
    resolve,
    spellLink: (attrs) => spellStoredLink(attrs, holder, resolve(attrs), "holder"),
    spellSource(attrs): SpelledHref {
      if (attrs.src.startsWith(ASSET_PREFIX)) {
        const address = catalog.assetAddress(attrs.src.slice(ASSET_PREFIX.length));
        if (address === undefined) onMiss(attrs.src);
        if (!address) return UNSPELLED_UPLOAD;
        return address.kind === "path"
          ? {
              href: address.path,
              address: address.path,
            }
          : {
              href: address.unmounted
                ? address.uri
                : storedHref({ kind: "document", uri: address.uri }, ""),
              address: address.uri,
            };
      }
      const link = { ref: attrs.ref, href: attrs.src };
      const resolution =
        parseLinkRef(attrs.ref)?.kind === "folder" ? { kind: "gone" as const } : resolve(link);
      return spellStoredLink(link, holder, resolution, "holder");
    },
    documentFor(uri) {
      const document = catalog.documentFor(uri);
      if (document === undefined) onMiss(uri);
      return document ?? null;
    },
    folderFor(uri) {
      const folder = catalog.folderAt(uri);
      if (folder === undefined) onMiss(uri);
      return folder ?? null;
    },
    assetFor(spacePath) {
      const parsed = parseToolAddress(spacePath);
      if (parsed?.mount.kind !== "space") return null;
      const uri = parsed.normalized;
      const id = catalog.assetFor(uri);
      if (id === undefined) onMiss(uri);
      return id ?? null;
    },
    isLive(link) {
      const resolution = resolve(
        link.ref.startsWith(ASSET_PREFIX)
          ? { ref: `doc:${link.ref.slice(ASSET_PREFIX.length)}`, href: link.href }
          : link,
      );
      return resolution.kind === "document" || resolution.kind === "folder";
    },
  };
}

export type WrittenGrammar = "link" | "source";

export type FreshAssignment =
  | { kind: "literal" }
  | { kind: "document"; ref: DocumentRef; href: string }
  | { kind: "folder"; ref: FolderRef; href: string }
  | { kind: "folder-address"; href: string }
  | { kind: "ahead"; ref: AheadRef; href: string; address: string };

/**
 * Pass 3 of ref assignment, the same on server and client: classify under the
 * holder grammar; an internal document address names the document `documentFor`
 * finds there (exact, then unique extension-omitted), while a directory address
 * names the folder `folderFor` finds there. When a bare relative path finds
 * nothing beside the document, try the same path from the Space root before
 * falling back to an ahead ref (or missing folder address) beside the document.
 * External and contextual hrefs, and a source root (no address to mint for),
 * stay literal.
 */
export function assignFreshLink(input: {
  href: string;
  grammar: WrittenGrammar;
  holderUri: string | null;
  documentFor: (
    uri: string,
  ) =>
    | (Pick<CatalogDocument, "documentId" | "uri"> & Partial<Pick<CatalogDocument, "presence">>)
    | null;
  folderFor: (uri: string) => { folderId: string; uri: string } | null;
  mint?: () => AheadRef;
}): FreshAssignment {
  const classify = (holderUri: string | null) =>
    input.grammar === "link"
      ? classifyWrittenLink(input.href, holderUri)
      : classifyWrittenSource(input.href, holderUri);
  const classified = classify(input.holderUri);
  if (classified.kind !== "internal") return { kind: "literal" };
  const fallbackRoot = spaceRootFallbackHolder(input.href, input.holderUri);
  const fallbackClassified = fallbackRoot ? classify(fallbackRoot) : null;
  const fallback =
    fallbackClassified?.kind === "internal" &&
    (fallbackClassified.uri !== classified.uri || fallbackClassified.target !== classified.target)
      ? fallbackClassified
      : null;

  if (classified.target === "folder") {
    if (input.grammar === "source") return { kind: "literal" };
    const folder = input.folderFor(classified.uri);
    if (folder) {
      return {
        kind: "folder",
        ref: folderRef(folder.folderId),
        href: storedHref({ kind: "folder", uri: folder.uri }, classified.suffix),
      };
    }
    if (fallback?.target === "folder") {
      const rootFolder = input.folderFor(fallback.uri);
      if (rootFolder) {
        return {
          kind: "folder",
          ref: folderRef(rootFolder.folderId),
          href: storedHref({ kind: "folder", uri: rootFolder.uri }, fallback.suffix),
        };
      }
    }
    return {
      kind: "folder-address",
      href: storedHref({ kind: "folder", uri: classified.uri }, classified.suffix),
    };
  }
  const document = input.documentFor(classified.uri);
  if (document && document.presence !== "draft")
    return {
      kind: "document",
      ref: documentRef(document.documentId),
      href: storedHref({ kind: "document", uri: document.uri }, classified.suffix),
    };
  if (!document && fallback?.target === "document") {
    const rootDocument = input.documentFor(fallback.uri);
    if (rootDocument && rootDocument.presence !== "draft") {
      return {
        kind: "document",
        ref: documentRef(rootDocument.documentId),
        href: storedHref({ kind: "document", uri: rootDocument.uri }, fallback.suffix),
      };
    }
    if (rootDocument) {
      const address = aheadAddress(rootDocument.uri, input.grammar);
      if (address) {
        const ref = (input.mint ?? mintAheadRef)();
        return {
          kind: "ahead",
          ref: aheadRefWithTarget(ref, rootDocument.documentId),
          href: storedHref({ kind: "document", uri: address }, fallback.suffix),
          address,
        };
      }
    }
  }
  const address = aheadAddress(document?.uri ?? classified.uri, input.grammar);
  if (!address) return { kind: "literal" };
  const ref = (input.mint ?? mintAheadRef)();
  return {
    kind: "ahead",
    ref: document ? aheadRefWithTarget(ref, document.documentId) : ref,
    href: storedHref({ kind: "document", uri: address }, classified.suffix),
    address,
  };
}

/**
 * A written href as it is bound: a bare `.meridian/uploads/name` means the writing chat's file only while
 * read from that chat, and a document outlives it, so a freshly written one is qualified to that
 * chat (`/.meridian/chats/<chat>/uploads/name`). Preparation (`writtenAddresses`) and assignment
 * (`assignFreshLink` callers) both read the href through here, so the address loaded is the
 * address bound.
 */
export function qualifyWrittenHref(href: string, uploadsChat: string | undefined): string {
  if (!uploadsChat) return href;
  const resolved = resolveDocumentHref(href, null);
  if (!resolved) return href;
  const target = parseToolAddress(resolved.uri);
  if (target?.mount.kind !== "uploads" || target.mount.chatRef) return href;
  const uri = formatAddress({ ...target, mount: { kind: "uploads", chatRef: uploadsChat } });
  return storedHref({ kind: resolved.kind, uri }, resolved.suffix);
}

/**
 * The decoded addresses written links and sources in `blocks` may resolve to:
 * what a host must load before assigning their refs. Both resolve against the
 * holder (and, for bare relative paths, the Space root fallback) after
 * `qualifyWrittenHref`.
 */
export function writtenAddresses(
  blocks: readonly PMNode[],
  holderUri: string | null,
  uploadsChat?: string,
): ResolvedDocumentHref[] {
  const out = new Map<string, ResolvedDocumentHref>();
  const add = (target: ResolvedDocumentHref | null) => {
    if (target) out.set(`${target.kind}:${target.uri}`, target);
  };
  for (const { kind, attrs } of walkLinkOccurrences(blocks)) {
    const href = qualifyWrittenHref(attrs.href, uploadsChat);
    const resolveFor = (baseUri: string | null) =>
      kind === "link"
        ? internalTarget(classifyWrittenLink(href, baseUri))
        : writtenSourceTarget(href, baseUri);
    add(resolveFor(holderUri));
    const fallbackRoot = spaceRootFallbackHolder(href, holderUri);
    if (fallbackRoot) add(resolveFor(fallbackRoot));
  }
  return [...out.values()];
}

/**
 * Where each `ahead:` ref in `blocks` points now. Only a settled ref names a document: a copy
 * reads these from the same scope that spelled its cut, so it can remap a settled ref like a
 * `doc:` one.
 */
export function settledAheads(
  blocks: readonly PMNode[],
  scope: Pick<HolderLinkScope, "resolve">,
): ReadonlyMap<string, string> {
  const settled = new Map<string, string>();
  for (const occurrence of walkLinkOccurrences(blocks)) {
    const identity = occurrenceIdentity(occurrence);
    if (!identity?.startsWith("ahead:")) continue;
    const resolution = scope.resolve({ ref: identity, href: occurrence.attrs.href });
    if (resolution.kind === "document" && resolution.document) {
      settled.set(identity, resolution.document.documentId);
    }
  }
  return settled;
}

export function writtenSourceTarget(
  src: string,
  holderUri: string | null,
): ResolvedDocumentHref | null {
  const written = classifyWrittenSource(src, holderUri);
  return written.kind === "internal" && written.target === "document"
    ? { kind: "document", uri: written.uri, suffix: written.suffix }
    : null;
}

export function spaceRootFallbackHolder(href: string, holderUri: string | null): string | null {
  if (!holderUri) return null;
  if (
    href.startsWith("/") ||
    href.startsWith("./") ||
    href.startsWith("../") ||
    href.startsWith("~")
  )
    return null;
  const holder = parseToolAddress(holderUri);
  if (!holder || holder.mount.kind === "home") return null;
  if (holder.mount.kind === "mount") {
    return holder.path ? formatAddress({ mount: holder.mount, path: "" }) : null;
  }
  if (holder.mount.kind === "space" && !holder.path) return null;
  return "/";
}

function internalTarget(written: WrittenLinkClass): ResolvedDocumentHref | null {
  return written.kind === "internal"
    ? { kind: written.target, uri: written.uri, suffix: written.suffix }
    : null;
}
