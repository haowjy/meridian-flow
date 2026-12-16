import { t } from "@lingui/core/macro";
import { titleFromPath } from "@meridian/contracts";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import type { DraftItem } from "@meridian/contracts/drafts";
import { readSegment } from "@meridian/contracts/protocol";
import { type DisplayLocation, folderOf } from "@/features/chat/document-display-name";
import { areaOf, schemeLabel } from "@/features/project/context/context-schemes";
import type { FolderChange } from "./tree-groups";

type FolderPlace = { kind: "folder"; name: string } | { kind: "top" };

type DraftFileSummaryInput = Pick<
  DraftItem,
  "tree" | "contextLocation" | "documentName" | "isNew" | "pending"
>;

export type FileChangeView = "changes" | "draft" | "live";

export type ChangeBadgeKind = "new" | "deleted" | "moved" | "renamed";

export function fileChangeBadge(item: DraftFileSummaryInput): ChangeBadgeKind | null {
  if (item.isNew) return "new";
  if (item.tree?.deleted) return "deleted";
  if (item.tree?.movedFrom && item.contextLocation) {
    const from = item.tree.movedFrom;
    const to = item.contextLocation;
    const moved = from.scheme !== to.scheme || folderOf(from.path) !== folderOf(to.path);
    if (moved) return "moved";
    if (nameOf(from) !== nameOf(to)) return "renamed";
  }
  return null;
}

export function folderChangeBadge(change: FolderChange): ChangeBadgeKind | null {
  if (change.kind === "new") return "new";
  if (change.kind === "deleted") return "deleted";
  if (change.moved) return "moved";
  if (change.was) return "renamed";
  return null;
}

const nameOf = (location: DisplayLocation | null | undefined) =>
  (location && titleFromPath(location.path)) || t`Untitled document`;

function folderSegmentsOf(location: NonNullable<DraftItem["contextLocation"]>): string[] {
  const { area, rest } = areaOf(location.scheme, location.path);
  const folders = rest
    .split("/")
    .filter(Boolean)
    .slice(0, -1)
    .map((segment) => readSegment(segment).name)
    .filter((name) => name !== COMMENT_FOLDER);
  return area !== schemeLabel(location.scheme) ? [area, ...folders] : folders;
}

function folderPlaceOf(segments: readonly string[], other?: readonly string[]): FolderPlace {
  const leaf = segments.at(-1);
  if (!leaf) return { kind: "top" };
  const sameLeaf = other !== undefined && other.at(-1) === leaf;
  return { kind: "folder", name: sameLeaf ? segments.slice(-2).join("/") : leaf };
}

function movingToCopy(to: FolderPlace): string {
  return to.kind === "top" ? t`Moving to the top` : t`Moving to ${to.name}`;
}

function movedFromCopy(from: FolderPlace): string {
  return from.kind === "top" ? t`Moved from the top` : t`Moved from ${from.name}`;
}

function hasTreeLine(item: Pick<DraftItem, "tree" | "contextLocation" | "isNew">): boolean {
  if (item.isNew) return false;
  return item.tree?.deleted === true || Boolean(item.tree?.movedFrom && item.contextLocation);
}

export function hasApply(
  item: Pick<DraftItem, "tree" | "contextLocation" | "isNew" | "pending">,
): boolean {
  return item.pending || item.isNew || hasTreeLine(item);
}

function isTreeOnly(
  item: Pick<DraftItem, "tree" | "contextLocation" | "isNew" | "pending">,
): boolean {
  return item.tree?.deleted === true || (!item.pending && hasTreeLine(item));
}

export function opensAsDocument(
  item: Pick<DraftItem, "tree" | "contextLocation" | "isNew" | "pending" | "binary">,
): boolean {
  return item.pending || (item.isNew && !item.binary) || isTreeOnly(item);
}

export function fileChangeLine(
  item: DraftFileSummaryInput,
  view: FileChangeView = "changes",
): string | null {
  if (item.isNew) {
    if (view !== "changes") return t`New in this draft`;
    const folder = item.contextLocation
      ? folderPlaceOf(folderSegmentsOf(item.contextLocation))
      : null;
    if (folder?.kind !== "folder") return t`New`;
    const place = folder.name;
    return t`New in ${place}`;
  }
  if (item.tree?.deleted) return t`Deleted`;
  const parts: string[] = [];
  if (item.tree?.movedFrom && item.contextLocation) {
    const from = item.tree.movedFrom;
    const to = item.contextLocation;
    const was = nameOf(from);
    const newName = nameOf(to);
    const renamed = was !== newName;
    const moved = from.scheme !== to.scheme || folderOf(from.path) !== folderOf(to.path);
    if (renamed) {
      parts.push(view === "live" ? t`Renaming to ${newName}` : t`Was ${was}`);
    }
    if (moved) {
      const fromSegments = folderSegmentsOf(from);
      const toSegments = folderSegmentsOf(to);
      parts.push(
        view === "draft"
          ? movedFromCopy(folderPlaceOf(fromSegments, toSegments))
          : movingToCopy(folderPlaceOf(toSegments, fromSegments)),
      );
    }
    if (!renamed && !moved) {
      parts.push(t`Changing position`);
    }
  }
  if (item.pending) parts.push(t`Edited`);
  return parts.length > 0 ? parts.join(". ") : null;
}

export function folderChangeTooltip(change: FolderChange): string | null {
  return change.kind === "new" ? t`New in this draft` : folderChangeLine(change) || null;
}

export function folderChangeLine(change: FolderChange): string {
  if (change.kind === "new") return t`New`;
  if (change.kind === "deleted") return t`Deleted`;
  const into = change.moved && change.moved !== "top" ? change.moved.into : null;
  const movedLine =
    change.moved === "top" ? t`Moving to the top` : into ? t`Moving into ${into}` : null;
  return [change.was ? t`Was ${change.was}` : null, movedLine].filter(Boolean).join(". ");
}
