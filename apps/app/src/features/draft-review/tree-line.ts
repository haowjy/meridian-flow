import { t } from "@lingui/core/macro";
import { titleFromPath } from "@meridian/contracts";
import { COMMENT_FOLDER, UNFILED_ROOT } from "@meridian/contracts/address";
import type { DocumentDraftHint, DraftItem } from "@meridian/contracts/drafts";
import { readSegment } from "@meridian/contracts/protocol";
import { type DisplayLocation, describeMove } from "@/features/chat/document-display-name";
import type { FolderChange } from "./tree-groups";

export type FolderPlace = { kind: "folder"; name: string } | { kind: "top" };

export type TreeLine =
  | { kind: "rename" | "reorder"; name: string; place: string }
  | { kind: "move"; name: string; place: string; from: FolderPlace | null; to: FolderPlace | null }
  | { kind: "delete"; name: string };

type DraftFileSummaryInput = Pick<
  DraftItem,
  "tree" | "contextLocation" | "documentName" | "isNew" | "pending"
>;

const nameOf = (location: DisplayLocation | null | undefined) =>
  (location && titleFromPath(location.path)) || t`Untitled document`;

function lastFolderSegment(segments: readonly string[]): string | null {
  return (
    segments
      .slice(0, -1)
      .map((segment) => readSegment(segment).name)
      .filter((name) => name !== COMMENT_FOLDER)
      .at(-1) ?? null
  );
}

function parentFolderOf(
  location: Pick<DisplayLocation, "scheme" | "path"> | null | undefined,
): FolderPlace | null {
  if (!location?.path) return null;
  const trimmed = location.path.replace(/^\/+/, "");
  if (location.scheme === "space" && trimmed.startsWith(`${UNFILED_ROOT}/`)) {
    const segments = trimmed
      .slice(UNFILED_ROOT.length)
      .replace(/^\/+/, "")
      .split("/")
      .filter(Boolean);
    if (segments.length === 0) return null;
    return { kind: "folder", name: lastFolderSegment(segments) ?? t`Unfiled` };
  }
  const segments = trimmed.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  const folder = lastFolderSegment(segments);
  return folder ? { kind: "folder", name: folder } : { kind: "top" };
}

function movingToCopy(to: FolderPlace | null): string {
  if (!to) return t`Moved`;
  return to.kind === "top" ? t`Moving to the top` : t`Moving to ${to.name}`;
}

function movedFromCopy(from: FolderPlace | null): string {
  if (!from) return t`Moved`;
  return from.kind === "top" ? t`Moved from the top` : t`Moved from ${from.name}`;
}

export function treeLineOf(
  item: Pick<DraftItem, "tree" | "contextLocation" | "documentName">,
): TreeLine | null {
  const { tree } = item;
  if (tree?.deleted)
    return { kind: "delete", name: item.documentName || nameOf(item.contextLocation) };
  if (!tree?.movedFrom || !item.contextLocation) return null;
  const move = describeMove(tree.movedFrom, item.contextLocation);
  if (move.kind === "move") {
    return {
      kind: "move",
      name: nameOf(tree.movedFrom),
      place: move.place,
      from: parentFolderOf(tree.movedFrom),
      to: parentFolderOf(item.contextLocation),
    };
  }
  return { kind: move.kind, name: nameOf(tree.movedFrom), place: move.place };
}

export function hasTreeLine(
  item: Pick<DraftItem, "tree" | "contextLocation" | "documentName" | "isNew">,
): boolean {
  return !item.isNew && treeLineOf(item) !== null;
}

export function hasApply(
  item: Pick<DraftItem, "tree" | "contextLocation" | "documentName" | "isNew" | "pending">,
): boolean {
  return item.pending || item.isNew || hasTreeLine(item);
}

export function isTreeOnly(
  item: Pick<DraftItem, "tree" | "contextLocation" | "documentName" | "isNew" | "pending">,
): boolean {
  return item.tree?.deleted === true || (!item.pending && hasTreeLine(item));
}

export function opensAsDocument(
  item: Pick<
    DraftItem,
    "tree" | "contextLocation" | "documentName" | "isNew" | "pending" | "binary"
  >,
): boolean {
  return item.pending || (item.isNew && !item.binary) || isTreeOnly(item);
}

export function fileChangeSummary(item: DraftFileSummaryInput): string | null {
  if (item.isNew) {
    const place = parentFolderOf(item.contextLocation);
    return place?.kind === "folder" ? t`New in ${place.name}` : t`New`;
  }
  const line = treeLineOf(item);
  if (line?.kind === "delete") return t`Deleted`;
  if (line?.kind === "rename") return t`Was ${line.name}`;
  if (line?.kind === "move") return movingToCopy(line.to);
  if (line?.kind === "reorder") return t`Changing position`;
  return item.pending ? t`Edited` : null;
}

export function fileChangeTooltip(
  item: DraftFileSummaryInput,
  showing: "live" | "draft",
): string | null {
  if (item.isNew) return t`New in this draft`;
  const line = treeLineOf(item);
  if (line?.kind === "delete") return t`Deleted`;
  if (line?.kind === "rename") {
    return showing === "live" ? t`Renaming to ${line.place}` : t`Was ${line.name}`;
  }
  if (line?.kind === "move") {
    return showing === "draft" ? movedFromCopy(line.from) : movingToCopy(line.to);
  }
  if (line?.kind === "reorder") return t`Changing position`;
  return item.pending ? t`Edited` : null;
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

export type PendingTreeChange = {
  work: string | null;
  line: Exclude<DocumentDraftHint["tree"], null>;
};

export function treeNoticeSentence(
  change: PendingTreeChange,
  from: DisplayLocation | null,
): string {
  const { work } = change;
  if ("deleted" in change.line)
    return work ? t`${work} is deleting this.` : t`A chat is deleting this.`;
  const move = from ? describeMove(from, change.line.movedTo) : null;
  const place = move?.place ?? nameOf(change.line.movedTo);
  if (move?.kind === "reorder")
    return work ? t`${work} is reordering this.` : t`A chat is reordering this.`;
  if (move?.kind === "rename")
    return work
      ? t`${work} is renaming this to ${place}.`
      : t`A chat is renaming this to ${place}.`;
  return work ? t`${work} is moving this to ${place}.` : t`A chat is moving this to ${place}.`;
}

export function treeNoticeLabel(
  changes: readonly PendingTreeChange[],
  from: DisplayLocation | null,
): string {
  const [only] = changes;
  if (changes.length > 1 || !only) return t`Pending moves and deletes`;
  if ("deleted" in only.line) return t`Pending delete`;
  const kind = from ? describeMove(from, only.line.movedTo).kind : "move";
  return kind === "rename"
    ? t`Pending rename`
    : kind === "reorder"
      ? t`Pending reorder`
      : t`Pending move`;
}
