import { parseToolAddress } from "@meridian/contracts/address";
import type {
  ContextOwner,
  CopyContextEntryView,
  ProjectContextTreeScheme,
} from "@meridian/contracts/protocol";
import { entryTitle, sourceMount } from "@meridian/contracts/protocol";
import type { TrashEntry } from "@/client/query/useDocumentTrash";
import type { CopyPlace, EntryRef, ReferenceSubject } from "@/core/editor/landing/drag-payload";
import type { TreeEntry } from "@/core/project-tree/tree-view";

export type { CopyPlace, EntryRef };

export const entryKey = (ref: EntryRef): string => `${ref.kind}:${ref.id}`;

export type DragEntry = ReferenceSubject & { view: CopyContextEntryView };

export type DragSource = "list-row" | "reference" | "trash";

export type EntryDrag = { entries: readonly DragEntry[]; source: DragSource };

export function trashDragEntry(
  entry: Pick<TrashEntry, "nodeId" | "kind" | "name" | "filetype">,
): DragEntry {
  return {
    ref: trashRef(entry),
    name: entryTitle(entry),
    kind: entry.kind === "folder" ? "folder" : "document",
    view: LIVE_VIEW,
  };
}

export function trashRef(entry: Pick<TrashEntry, "nodeId" | "kind">): EntryRef {
  return { kind: entry.kind === "folder" ? "folder" : "file", id: entry.nodeId };
}

export const LIVE_VIEW: CopyContextEntryView = { kind: "live" };

export function dragEntry(node: TreeEntry, draft?: string): DragEntry {
  return {
    ref:
      node.kind === "file"
        ? { kind: "file", id: node.documentId }
        : { kind: "folder", id: node.entryId },
    name: entryTitle(node),
    kind: node.kind === "dir" ? "folder" : node.editable ? "document" : "asset",
    view: draft === undefined ? LIVE_VIEW : { kind: "draft", draft },
  };
}

export function buildDragEntry(
  node: TreeEntry,
  scheme: ProjectContextTreeScheme,
  owner: ContextOwner,
  draftId: string | undefined,
): DragEntry {
  const mount = parseToolAddress(node.uri)?.mount;
  const draft = mount?.kind === "space" ? draftId : undefined;
  const mountAlias = mount?.kind === "mount" ? mount.alias : undefined;
  return {
    ...dragEntry(node, draft),
    ...(mountAlias ? { copyFrom: { scheme, mountAlias, owner, path: node.path } } : {}),
  };
}

export function entrySystem(scheme: ProjectContextTreeScheme, owner: ContextOwner): string {
  const { kind } = sourceMount(scheme);
  if (kind === "home") return "user";
  if (kind === "space") return "project";
  return `${scheme}:${owner.chatThreadId ?? owner.rootThreadId ?? owner.workId ?? ""}`;
}
