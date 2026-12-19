import type { TreeListRef } from "@meridian/contracts/protocol";
import { useCallback } from "react";
import { type InlineEdit, useInlineEdit } from "@/components/ui/use-inline-edit";
import type { ContextCreateKind } from "./context-create-kind";
import {
  entryNameStemEnd,
  type NamedEntry,
  storedDocumentName,
  validateContextEntryName,
} from "./context-entry-name";
import { useEntryActions } from "./entry-drag/entry-actions";

export type UseRenameEntryFormOptions = {
  projectId: string;
  entryId: string;
  currentName: string;
  row?: NamedEntry;
  kind: ContextCreateKind;
  list?: TreeListRef;
  onDone: () => void;
};

export type RenameEntryForm = InlineEdit;

export function useRenameEntryForm({
  projectId,
  entryId,
  currentName,
  row,
  kind,
  list,
  onDone,
}: UseRenameEntryFormOptions): RenameEntryForm {
  const actions = useEntryActions(projectId);
  const select = useCallback(
    (input: HTMLInputElement) => {
      const end = row?.filetype === "source" ? currentName.length : entryNameStemEnd(currentName);
      input.setSelectionRange(0, end);
    },
    [currentName, row],
  );

  return useInlineEdit({
    initial: currentName,
    unchanged: currentName,
    validate: validateContextEntryName,
    onCommit: (typed) => {
      const name = kind === "file" ? storedDocumentName(typed, row) : typed;
      if (name !== currentName)
        (list ? actions.inList(list) : actions.holding(entryId).list).rename(entryId, name);
      onDone();
    },
    onCancel: onDone,
    select,
  });
}
