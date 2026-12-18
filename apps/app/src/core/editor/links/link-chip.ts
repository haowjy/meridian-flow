import { t } from "@lingui/core/macro";
import {
  classifyLinkTarget,
  type InternalLinkTarget,
  isInternalLinkTarget,
  type LinkTarget,
  linkTargetHref,
} from "@meridian/contracts";
import {
  type Address,
  classifyDocumentKind,
  parseToolAddress,
  resolveHref,
} from "@meridian/contracts/address";
import {
  classifyFiletype,
  documentFileTypeFor,
  filetypeForKnownPath,
  PROJECT_CONTEXT_TREE_SCHEMES,
  type ProjectContextTreeScheme,
  sourcePathOf,
} from "@meridian/contracts/protocol";
import type { UploadState } from "@/core/uploads/upload-store";
import { fileTypeLabel } from "@/lib/file-type-label";
import { formatBytes } from "@/lib/format-size";

import type { LinkResolutionEntry } from "./link-resolution";

export type LinkChipIcon = ProjectContextTreeScheme | "file" | "folder" | "image" | "note";

export type LinkChip = { state: "filled" | "dashed" | "draft"; icon: LinkChipIcon };

export function chipLinkTarget(href: unknown): InternalLinkTarget | null {
  const target = typeof href === "string" ? classifyLinkTarget(href) : null;
  return target && isInternalLinkTarget(target) ? target : null;
}

export const LINK_CHIP_ICONS: readonly LinkChipIcon[] = [
  ...PROJECT_CONTEXT_TREE_SCHEMES,
  "file",
  "folder",
  "image",
  "note",
];

export function linkChip(
  target: LinkTarget,
  entry: LinkResolutionEntry | null,
  baseUri: string | null = null,
): LinkChip | null {
  if (target.kind === "external") return null;
  if (entry?.state === "document") {
    const fileType = classifyFiletype(entry.document.file?.fileType);
    return {
      state: entry.draft ? "draft" : "filled",
      icon: documentIcon(
        parseToolAddress(entry.document.uri),
        entry.document.path,
        (fileType.kind === "binary" && fileType.fileType === "image") ||
          Boolean(entry.document.file?.mimeType?.startsWith("image/")),
      ),
    };
  }
  if (entry?.state === "folder") return { state: "filled", icon: "folder" };
  if (target.addressKind === "folder")
    return {
      state: entry?.state === "gone" ? "dashed" : "filled",
      icon: "folder",
    };
  const holder = baseUri ? parseToolAddress(baseUri) : null;
  const icon = documentIcon(resolveHref(linkTargetHref(target), holder) ?? holder, null);
  const reachesNothing =
    entry?.state === "missing" || entry?.state === "gone" || entry?.state === "abandoned";
  return { state: reachesNothing ? "dashed" : "filled", icon };
}

export function referenceChip(
  reference: { kind: "document" | "folder"; uri: string },
  available = true,
): LinkChip {
  return {
    state: available ? "filled" : "dashed",
    icon:
      reference.kind === "folder" ? "folder" : documentIcon(parseToolAddress(reference.uri), null),
  };
}

export function linkChipAttributes(chip: LinkChip): {
  "data-link-chip": LinkChip["state"];
  "data-link-chip-icon": LinkChipIcon;
} {
  return { "data-link-chip": chip.state, "data-link-chip-icon": chip.icon };
}

/**
 * The icon says what kind of thing the link opens: a note, a page, or a page in
 * a non-Space area (whose area icon it keeps). The Space's own files take the page icon,
 * not the Space's folder icon, so a chapter link never looks like a folder.
 */
function documentIcon(
  address: Address | null,
  fallbackPath: string | null,
  isImage = false,
): LinkChipIcon {
  const source = address && sourcePathOf(address);
  const path = source?.path ?? fallbackPath;
  if (
    isImage ||
    (path &&
      documentFileTypeFor({ filetype: filetypeForKnownPath(path), mimeType: "" }) === "image")
  )
    return "image";
  if (path && classifyDocumentKind(path) === "note") return "note";
  return !source || source.scheme === "space" || source.scheme === "uploads"
    ? "file"
    : source.scheme;
}

function fileFacts(name: string, mimeType: string, sizeBytes: number | null): string | null {
  const facts = [fileTypeLabel(name, mimeType), sizeBytes === null ? "" : formatBytes(sizeBytes)];
  const known = facts.filter(Boolean);
  return known.length > 0 ? known.join(", ") : null;
}

export function linkChipDetail(
  entry: LinkResolutionEntry | null,
  upload: UploadState | null,
): string | null {
  if (upload?.kind === "failed")
    return upload.retryable ? t`Upload failed. Click to retry` : upload.message;
  if (upload?.kind === "uploading")
    return upload.percent === null ? t`Uploading` : t`Uploading ${upload.percent}%`;
  if (entry?.state === "uploading") return t`Uploading`;
  if (entry?.state === "abandoned") return t`Never arrived`;
  if (entry?.state !== "document") return null;
  const { file, title, unmounted, path } = entry.document;
  if (unmounted) return `${unmounted.title} / ${path}`;
  if (!file) return null;
  return fileFacts(title, file.mimeType ?? "", file.sizeBytes);
}
