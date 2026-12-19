import {
  type AddressParts,
  isAddressRoot,
  parseToolAddress,
  resolveHref,
  spellHref,
} from "./address.js";
import { addressLeaves, hasRegisteredExtension, shownTitle } from "./protocol/document-filename.js";
import { readSegment, withSegmentName } from "./protocol/entry-segment.js";

export function splitDocumentHrefSuffix(value: string): { path: string; suffix: string } {
  const index = value.search(/[?#]/);
  return index < 0
    ? { path: value, suffix: "" }
    : { path: value.slice(0, index), suffix: value.slice(index) };
}

export type LinkAddressKind = "document" | "folder";
export type LinkAddress = { kind: LinkAddressKind; uri: string };
export type ResolvedDocumentHref = LinkAddress & { suffix: string };

export function resolveDocumentHref(
  href: string,
  baseUri: string | null,
): ResolvedDocumentHref | null {
  const { path, suffix } = splitDocumentHrefSuffix(href);
  const kind = path.endsWith("/") ? "folder" : "document";
  const address = resolveHref(path, baseUri ? parseToolAddress(baseUri) : null);
  return address && !isAddressRoot(address) ? { kind, uri: address.normalized, suffix } : null;
}

export function spellDocumentHref(holderUri: string | null, target: LinkAddress): string {
  const at = parseToolAddress(target.uri);
  if (!at || isAddressRoot(at)) throw new RangeError(`Invalid target address: ${target.uri}`);
  const holder = holderUri ? parseToolAddress(holderUri) : null;
  return spellHref(holder, at) + (target.kind === "folder" ? "/" : "");
}

export function documentTitleAt(address: AddressParts): string | null {
  return titleFromPath(address.path);
}

export function addressTitle(uri: string | null | undefined): string | null {
  if (!uri) return null;
  const at = parseToolAddress(uri);
  if (at && isAddressRoot(at)) return null;
  return titleFromPath(at ? at.path : uri);
}

function titleFromPath(path: string): string | null {
  const segment = path.split("/").filter(Boolean).at(-1);
  return segment ? shownTitle(readSegment(segment).name, "unknown") : null;
}

/** Where a typed address would create its document (`kb/Kael` → `kb/Kael.md`); ahead links wait there. */
export function typedDocumentPath(path: string): string {
  const slash = path.lastIndexOf("/");
  const leaf = path.slice(slash + 1);
  return path.slice(0, slash + 1) + (addressLeaves(leaf).at(-1) ?? leaf);
}

/** The stored names a link to `path` can reach: by name, then by stem (an omitted extension). */
export function documentPathCandidateNames(path: string): string[] {
  return addressLeaves(path.slice(path.lastIndexOf("/") + 1)).map((leaf) => readSegment(leaf).name);
}

export function omittedExtensionPath(path: string): string | null {
  const slash = path.lastIndexOf("/");
  const { name } = readSegment(path.slice(slash + 1));
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || !hasRegisteredExtension(name)) return null;
  return (
    path.slice(0, slash + 1) + withSegmentName(path.slice(slash + 1), (leaf) => leaf.slice(0, dot))
  );
}

function matchDocumentAddress<T>(
  candidates: readonly T[],
  path: string,
  pathOf: (candidate: T) => string,
): T | null {
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash + 1);
  for (const leaf of addressLeaves(path.slice(slash + 1))) {
    const found = candidates.find((candidate) => pathOf(candidate) === dir + leaf);
    if (found) return found;
  }
  return null;
}

export function matchDocumentPath<T>(
  candidates: readonly T[],
  path: string,
  pathOf: (candidate: T) => string,
): T | null {
  const found = matchDocumentAddress(candidates, path, pathOf);
  if (found) return found;
  const dir = path.slice(0, path.lastIndexOf("/") + 1);
  return matchOmittedExtension(
    candidates.filter((candidate) => pathOf(candidate).startsWith(dir)),
    path.slice(dir.length),
    (candidate) => pathOf(candidate).slice(dir.length),
  );
}

export function matchOmittedExtension<T>(
  candidates: readonly T[],
  leaf: string,
  segmentOf: (candidate: T) => string,
): T | null {
  const loose = candidates.filter(
    (candidate) => omittedExtensionPath(segmentOf(candidate)) === leaf,
  );
  return loose.length === 1 ? (loose[0] ?? null) : null;
}
