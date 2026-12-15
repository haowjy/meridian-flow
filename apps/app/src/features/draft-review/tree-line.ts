import { t } from "@lingui/core/macro";
import { titleFromPath } from "@meridian/contracts";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import type { DocumentDraftHint, DraftItem } from "@meridian/contracts/drafts";
import { readSegment } from "@meridian/contracts/protocol";
import { type DisplayLocation, describeMove } from "@/features/chat/document-display-name";
import type { FolderChange } from "./tree-groups";

export type TreeLine =
  | { kind: "rename" | "move" | "reorder"; name: string; place: string }
  | { kind: "delete"; name: string };

const nameOf = (location: DisplayLocation | null | undefined) =>
  (location && titleFromPath(location.path)) || t`Untitled document`;

/** The folder a path sits in, by name: a sidebar line names a folder rather than truncating a path. */
export function parentFolderName(path: string | undefined): string | null {
  const folder = path
    ?.split("/")
    .filter(Boolean)
    .slice(0, -1)
    .map((segment) => readSegment(segment).name)
    .filter((name) => name !== COMMENT_FOLDER)
    .at(-1);
  return folder ?? null;
}

export function treeLineOf(
  item: Pick<DraftItem, "tree" | "contextLocation" | "documentName">,
): TreeLine | null {
  const { tree } = item;
  if (tree?.deleted)
    return { kind: "delete", name: item.documentName || nameOf(item.contextLocation) };
  if (!tree?.movedFrom || !item.contextLocation) return null;
  const move = describeMove(tree.movedFrom, item.contextLocation);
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

export function fileChangeTooltip(
  file: Pick<DraftItem, "tree" | "contextLocation" | "documentName" | "isNew" | "pending">,
  showing: "live" | "draft",
): string | null {
  if (file.isNew) return t`New in this draft`;
  const line = treeLineOf(file);
  if (line?.kind === "delete") return t`Deleted`;
  if (line?.kind === "rename") {
    return showing === "live" ? t`Renaming to ${line.place}` : t`Was ${line.name}`;
  }
  if (line?.kind === "move") {
    const from = parentFolderName(file.tree?.movedFrom?.path);
    const to = parentFolderName(file.contextLocation?.path);
    if (showing === "draft" && from) return t`Moved from ${from}`;
    return to ? t`Moving to ${to}` : t`Moving to the top`;
  }
  if (line?.kind === "reorder") return t`Changing position`;
  if (file.pending) return t`Edited`;
  return null;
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
