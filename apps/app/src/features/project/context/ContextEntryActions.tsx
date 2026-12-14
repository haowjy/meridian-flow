import { plural } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  ArchiveRestore,
  Copy,
  CopyPlus,
  FilePlus,
  Files,
  Folder,
  FolderInput,
  FolderOutput,
  FolderPlus,
  ImportIcon,
  type LucideIcon,
  Pencil,
  StickyNote,
  Trash2,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useState } from "react";
import type { RowMenu, RowMenuEntry, RowMenuItem } from "@/components/ui/row-menu";
import type { DragEntry } from "./entry-drag/entry";
import {
  type EntryList,
  type SelectionGrant,
  type SelectionGroup,
  useOptionalEntrySelection,
} from "./entry-drag/selection";

export type EntryAction =
  | "new-file"
  | "new-folder"
  | "new-note"
  | "import-folder"
  | "import-files"
  | "rename"
  | "move"
  | "edit-copy"
  | "copy"
  | "extract-to-space"
  | "delete"
  | "restore";

type EntryActionSpec = {
  action: EntryAction;
  label: ReactNode;
  icon: LucideIcon;
  group: "create" | "manage";
  destructive?: true;
  inImportMenu?: true;
};

const ENTRY_ACTIONS: readonly EntryActionSpec[] = [
  { action: "new-file", label: <Trans>New file</Trans>, icon: FilePlus, group: "create" },
  { action: "new-folder", label: <Trans>New folder</Trans>, icon: FolderPlus, group: "create" },
  { action: "new-note", label: <Trans>New note</Trans>, icon: StickyNote, group: "create" },
  {
    action: "import-folder",
    label: <Trans>Folder…</Trans>,
    icon: Folder,
    group: "create",
    inImportMenu: true,
  },
  {
    action: "import-files",
    label: <Trans>Files…</Trans>,
    icon: Files,
    group: "create",
    inImportMenu: true,
  },
  { action: "rename", label: <Trans>Rename</Trans>, icon: Pencil, group: "manage" },
  { action: "move", label: <Trans>Move…</Trans>, icon: FolderInput, group: "manage" },
  { action: "edit-copy", label: <Trans>Edit a copy</Trans>, icon: CopyPlus, group: "manage" },
  { action: "copy", label: <Trans>Copy to…</Trans>, icon: Copy, group: "manage" },
  {
    action: "extract-to-space",
    label: <Trans>Extract to space…</Trans>,
    icon: FolderOutput,
    group: "manage",
  },
  {
    action: "delete",
    label: <Trans>Trash</Trans>,
    icon: Trash2,
    group: "manage",
    destructive: true,
  },
  { action: "restore", label: <Trans>Restore</Trans>, icon: ArchiveRestore, group: "manage" },
];

function selectionNoun(entries: readonly DragEntry[]): "file" | "folder" | "item" {
  const [first] = entries;
  if (!first || entries.some((entry) => entry.ref.kind !== first.ref.kind)) return "item";
  return first.ref.kind === "folder" ? "folder" : "file";
}

function selectionActions(group: SelectionGroup): EntryActionSpec[] {
  const n = group.entries.length;
  const noun = selectionNoun(group.entries);
  const specs: EntryActionSpec[] = [];
  if (group.grants.includes("move") && group.crossesLists)
    specs.push({
      action: "copy",
      icon: Copy,
      group: "manage",
      label:
        noun === "file"
          ? plural(n, { one: "Copy # file to…", other: "Copy # files to…" })
          : noun === "folder"
            ? plural(n, { one: "Copy # folder to…", other: "Copy # folders to…" })
            : plural(n, { one: "Copy # item to…", other: "Copy # items to…" }),
    });
  else if (group.grants.includes("move"))
    specs.push({
      action: "move",
      icon: FolderInput,
      group: "manage",
      label:
        noun === "file"
          ? plural(n, { one: "Move # file…", other: "Move # files…" })
          : noun === "folder"
            ? plural(n, { one: "Move # folder…", other: "Move # folders…" })
            : plural(n, { one: "Move # item…", other: "Move # items…" }),
    });
  if (group.grants.includes("delete"))
    specs.push({
      action: "delete",
      icon: Trash2,
      group: "manage",
      destructive: true,
      label:
        noun === "file"
          ? plural(n, { one: "Trash # file", other: "Trash # files" })
          : noun === "folder"
            ? plural(n, { one: "Trash # folder", other: "Trash # folders" })
            : plural(n, { one: "Trash # item", other: "Trash # items" }),
    });
  if (group.grants.includes("restore"))
    specs.push({
      action: "restore",
      icon: ArchiveRestore,
      group: "manage",
      label:
        noun === "file"
          ? plural(n, { one: "Restore # file", other: "Restore # files" })
          : plural(n, { one: "Restore # item", other: "Restore # items" }),
    });
  return specs;
}

const SELECTION_GRANTS = ["move", "delete", "restore"] as const satisfies readonly SelectionGrant[];

export function useEntryMenu(
  entry: DragEntry,
  actions: readonly EntryAction[],
  run: (action: EntryAction, selection: readonly DragEntry[] | null) => void,
  list: EntryList,
): RowMenu | undefined {
  const selection = useOptionalEntrySelection();
  const [group, setGroup] = useState<SelectionGroup | null>(null);
  const grants = SELECTION_GRANTS.filter((grant) => actions.includes(grant)).join(" ");
  useLayoutEffect(
    () => selection?.grant(entry, grants ? (grants.split(" ") as SelectionGrant[]) : [], list),
    [selection, entry, grants, list],
  );
  if (actions.length === 0) return undefined;
  const items = group
    ? selectionActions(group)
    : ENTRY_ACTIONS.filter((spec) => actions.includes(spec.action));
  return {
    groups: menuGroups(items),
    empty:
      group === null || items.length > 0 ? null : actions.includes("restore") ? (
        <Trans>Can't restore all of these</Trans>
      ) : (
        <Trans>Can't move or delete all of these</Trans>
      ),
    onOpen() {
      const opened = selection?.group(entry) ?? null;
      if (!opened) selection?.pick(entry);
      setGroup(opened);
    },
    onSelect(id) {
      const spec = items.find((candidate) => candidate.action === id);
      if (spec) run(spec.action, group?.entries ?? null);
    },
  };
}

function menuGroups(specs: readonly EntryActionSpec[]): RowMenuEntry[][] {
  const groups: RowMenuEntry[][] = [];
  let previous: EntryActionSpec | undefined;
  let imports: RowMenuItem[] | null = null;
  for (const spec of specs) {
    if (previous?.group !== spec.group) groups.push([]);
    previous = spec;
    const run = groups.at(-1) as RowMenuEntry[];
    const item = {
      id: spec.action,
      label: spec.label,
      icon: spec.icon,
      destructive: spec.destructive,
    };
    if (!spec.inImportMenu) run.push(item);
    else if (imports) imports.push(item);
    else {
      imports = [item];
      run.push({ id: "import", label: <Trans>Import…</Trans>, icon: ImportIcon, items: imports });
    }
  }
  return groups;
}
