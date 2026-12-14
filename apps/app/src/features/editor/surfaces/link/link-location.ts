import { t } from "@lingui/core/macro";
import {
  classifyDocumentKind,
  formatAddress,
  hiddenEntry,
  parseToolAddress,
  resolveHref,
} from "@meridian/contracts/address";
import { type ResolvedDocumentLink, sourcePathOf } from "@meridian/contracts/protocol";

import { type CreatableLinkScheme, isCreatableLinkScheme } from "@/core/editor/links";
import { linkCreationTarget } from "@/features/links/use-create-linked-document";
import { schemeLabel } from "@/lib/context-area";

export type NoteFolderLocation = {
  scheme: CreatableLinkScheme;
  folderPath: string;
};

export function currentFolderForHolder(holderUri: string | null): NoteFolderLocation | null {
  if (!holderUri) return null;
  const parsed = parseToolAddress(holderUri);
  const location = parsed && sourcePathOf(parsed);
  if (!location || !isCreatableLinkScheme(location.scheme)) return null;
  const segments = location.path.split("/").filter(Boolean);
  segments.pop();
  return {
    scheme: location.scheme,
    folderPath: segments.join("/"),
  };
}

export function noteFolderForHolder(holderUri: string | null): NoteFolderLocation | null {
  if (!holderUri) return null;
  const parsed = parseToolAddress(holderUri);
  const location = parsed && sourcePathOf(parsed);
  if (!location || !isCreatableLinkScheme(location.scheme)) return null;
  return {
    scheme: location.scheme,
    folderPath: noteFolderOf(location.path),
  };
}

export function resolveMissingLinkCreation(href: string, holderUri: string | null | undefined) {
  const baseAddress = holderUri ? parseToolAddress(holderUri) : null;
  const resolved = resolveHref(href, baseAddress);
  return linkCreationTarget(resolved ? formatAddress(resolved) : null);
}

export function isCurrentSpaceDocument(document: ResolvedDocumentLink): boolean {
  const mount = parseToolAddress(document.uri)?.mount;
  return document.scheme === "space" && !document.unmounted && mount?.kind !== "mount";
}

/** Owning folder of a document or note path: strips the filename, `.context`, and hidden system roots. */
export function owningFolderOfPath(filePath: string): string {
  const clean = filePath.replace(/^\/+/, "");
  const slash = clean.lastIndexOf("/");
  const folder = slash > 0 ? clean.slice(0, slash) : "";
  const owning = folder.replace(/(^|\/)\.context(\/.*)?$/, "").replace(/^\/+|\/+$/g, "");
  return owning && !hiddenEntry(owning) ? owning : "";
}

/** `.context` folder path where notes for `filePath` live. */
export function noteFolderOf(filePath: string): string {
  const owning = owningFolderOfPath(filePath);
  return owning ? `${owning}/.context` : ".context";
}

export function formatLocationLabel(
  area: string | null,
  path: string,
  kind: "note" | "doc" | "folder",
): string {
  const slash = path.lastIndexOf("/");
  const folder = slash > 0 ? path.slice(0, slash).replace(/^\/+/, "") : "";

  if (kind === "note") {
    const contextParent = owningFolderOfPath(path);
    const host = [area, contextParent].filter(Boolean).join("/");
    return host ? t`Note (${host})` : t`Note`;
  }

  if (kind === "folder") {
    const host = [area, folder].filter(Boolean).join("/");
    return host || t`Folder`;
  }

  return [area, folder].filter(Boolean).join("/");
}

export function documentLocationLabel(document: ResolvedDocumentLink): string {
  const mount = parseToolAddress(document.uri)?.mount;
  const isCurrentSpace = isCurrentSpaceDocument(document);
  const area = isCurrentSpace
    ? null
    : (document.unmounted?.title ??
      (mount?.kind === "mount" ? mount.alias : schemeLabel(document.scheme)));
  const kind = classifyDocumentKind(document.path) === "note" ? "note" : "doc";
  return formatLocationLabel(area, document.path, kind);
}
