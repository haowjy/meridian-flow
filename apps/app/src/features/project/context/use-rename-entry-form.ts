import { entryTitle, type TreeListRef } from "@meridian/contracts/protocol";
import { useCallback } from "react";
import { type InlineEdit, useInlineEdit } from "@/components/ui/use-inline-edit";
import type { ContextCreateKind } from "./context-create-kind";
import {
  entryNameSelectionEnd,
  type NamedEntry,
  storedDocumentName,
  validateContextEntryName,
} from "./context-entry-name";
import { useEntryActions } from "./entry-drag/entry-actions";

export type UseRenameEntryFormOptions = {
  projectId: string;
  entryId: string;
  entry: NamedEntry;
  kind: ContextCreateKind;
  list?: TreeListRef;
  onDone: () => void;
};

export type RenameEntryForm = InlineEdit;

export function useRenameEntryForm({
  projectId,
  entryId,
  entry,
  kind,
  list,
  onDone,
}: UseRenameEntryFormOptions): RenameEntryForm {
  const actions = useEntryActions(projectId);
  const shown = entryTitle(entry);
  const selectionEnd = entryNameSelectionEnd(entry);
  const select = useCallback(
    (input: HTMLInputElement) => input.setSelectionRange(0, selectionEnd),
    [selectionEnd],
  );

  return useInlineEdit({
    initial: shown,
    unchanged: shown,
    validate: validateContextEntryName,
    onCommit: (typed) => {
      const name = kind === "file" ? storedDocumentName(typed, entry) : typed;
      if (name !== entry.name)
        (list ? actions.inList(list) : actions.holding(entryId).list).rename(entryId, name);
      onDone();
    },
    onCancel: onDone,
    select,
  });
}
