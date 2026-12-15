import { parseToolAddress } from "@meridian/contracts/address";
import type { ContextOwner, ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { OpenDocumentOwner } from "@/client/stores";
import type { TreeDirectory, TreeEntry } from "@/core/project-tree/tree-view";
import { focusWhenFree } from "@/lib/focus-follow";
import { useShellTreeVersion } from "../tree-version";
import { type EntryAction, useEntryMenu } from "./ContextEntryActions";
import type { ContextCreateKind } from "./context-create-kind";
import { parentContextEntryPath } from "./context-entry-name";
import { buildDragEntry, type DragEntry } from "./entry-drag/entry";
import type { UseRenameEntryFormOptions } from "./use-rename-entry-form";

export type EntryCapabilities = readonly Exclude<
  EntryAction,
  | "new-file"
  | "new-folder"
  | "new-note"
  | "import-folder"
  | "import-files"
  | "edit-copy"
  | "original-file"
  | "extract-to-space"
>[];
export type EntryCreation = (kind: ContextCreateKind, parentPath: string) => void;

export type ImportHere = { start: (kind: "folder" | "files") => void; folders: boolean };

function entryActions(
  capabilities: EntryCapabilities,
  create?: EntryCreation,
  importHere?: ImportHere,
  canExtract?: boolean,
  canEditCopy?: boolean,
  canNewNote?: boolean,
  canOriginalFile?: boolean,
): readonly EntryAction[] {
  const manage: EntryAction[] = [
    ...(canEditCopy ? (["edit-copy"] as const) : []),
    ...capabilities,
    ...(canOriginalFile ? (["original-file"] as const) : []),
    ...(canExtract ? (["extract-to-space"] as const) : []),
  ];
  return create
    ? [
        "new-file",
        "new-folder",
        ...(canNewNote ? (["new-note"] as const) : []),
        ...(importHere?.folders ? (["import-folder"] as const) : []),
        ...(importHere ? (["import-files"] as const) : []),
        ...manage,
      ]
    : [...(canNewNote ? (["new-note"] as const) : []), ...manage];
}

export function useEntryInteraction({
  projectId,
  node,
  owner,
  scheme,
  capabilities,
  onRequestDelete,
  create,
  arriving,
  onArrived,
  importHere,
  onEditCopy,
  onExtractToSpace,
  onNewNote,
  onOriginalFile,
}: {
  projectId: string;
  node: TreeEntry;
  owner: ContextOwner;
  scheme: ProjectContextTreeScheme;
  capabilities: EntryCapabilities;
  onRequestDelete: (entries: readonly DragEntry[]) => void;
  create?: EntryCreation;
  arriving?: boolean;
  onArrived?: () => void;
  importHere?: ImportHere;
  onEditCopy?: () => void;
  onExtractToSpace?: (dir: TreeDirectory) => void;
  onNewNote?: () => void;
  onOriginalFile?: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const control = useRef<HTMLElement | null>(null);
  const refocus = useRef(false);
  const controlRef = useCallback((element: HTMLElement | null) => {
    control.current = element;
    if (!element || !refocus.current) return;
    refocus.current = false;
    focusWhenFree(element);
  }, []);
  useEffect(() => {
    if (!arriving) return;
    onArrived?.();
    if (control.current) focusWhenFree(control.current);
  }, [arriving, onArrived]);
  const [picking, setPicking] = useState<"move" | "copy" | null>(null);
  const [pickedSelection, setPickedSelection] = useState<readonly DragEntry[] | null>(null);
  const shell = useShellTreeVersion();
  const mount = parseToolAddress(node.uri)?.mount;
  const draftId = shell?.showing === "draft" ? shell.draftId : undefined;
  const entry = useMemo<DragEntry>(
    () => buildDragEntry(node, scheme, owner, draftId),
    [node, scheme, owner, draftId],
  );
  const id = node.entryId;
  const kind: "file" | "folder" = node.kind === "file" ? "file" : "folder";
  let resolvedOwner: OpenDocumentOwner = { workId: owner.workId ?? undefined };
  if (owner.rootThreadId) {
    const rootThreadRef =
      owner.rootThreadRef ??
      (mount?.kind === "scratch" && mount.owner?.kind === "chat" ? mount.owner.chatRef : undefined);
    if (!rootThreadRef) throw new Error("Scratch lineage entry requires its URI authority");
    resolvedOwner = { rootThreadId: owner.rootThreadId, rootThreadRef };
  }
  const actions: readonly EntryAction[] = entryActions(
    capabilities,
    create,
    node.kind === "dir" ? importHere : undefined,
    node.kind === "dir" && Boolean(onExtractToSpace),
    Boolean(onEditCopy),
    node.kind === "file" && Boolean(onNewNote),
    node.kind === "file" && Boolean(onOriginalFile),
  );
  const onAction = (action: EntryAction) => {
    if (!actions.includes(action)) return;
    if (action === "rename") setRenaming(true);
    else if (action === "move" || action === "copy") setPicking(action);
    else if (action === "edit-copy") onEditCopy?.();
    else if (action === "original-file") onOriginalFile?.();
    else if (action === "extract-to-space" && node.kind === "dir") onExtractToSpace?.(node);
    else if (action === "new-note") onNewNote?.();
    else if (action === "import-folder") importHere?.start("folder");
    else if (action === "import-files") importHere?.start("files");
    else if (action === "new-file" || action === "new-folder")
      create?.(
        action === "new-file" ? "file" : "folder",
        node.kind === "dir" ? node.path : parentContextEntryPath(node.path),
      );
    else if (action === "delete") onRequestDelete([entry]);
  };
  const menu = useEntryMenu(entry, actions, (action, selection) => {
    if (!selection) {
      setPickedSelection(null);
      onAction(action);
    } else if (action === "move" || action === "copy") {
      setPickedSelection(selection);
      setPicking(action);
    } else if (action === "delete") onRequestDelete(selection);
  });
  const rename: UseRenameEntryFormOptions = {
    projectId,
    entryId: id,
    currentName: node.name,
    ...(node.kind === "file" ? { row: node } : {}),
    kind,
    onDone: () => {
      refocus.current = true;
      setRenaming(false);
    },
  };
  return {
    renaming: renaming && actions.includes("rename"),
    rename,
    controlRef,
    actions,
    onAction,
    entry,
    menu,
    picker: {
      projectId,
      action: picking ?? "move",
      from: { scheme, owner: resolvedOwner },
      entry: { id, name: node.name, path: node.path, kind },
      selection: pickedSelection ?? undefined,
      open: picking !== null && actions.includes(picking),
      onOpenChange: (open: boolean) => {
        if (!open) {
          setPicking(null);
          setPickedSelection(null);
        }
      },
    },
  };
}
