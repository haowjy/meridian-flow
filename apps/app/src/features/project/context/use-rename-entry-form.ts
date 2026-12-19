import type { AddressParts } from "@meridian/contracts/address";
import type { NamedRow, TreeListRef } from "@meridian/contracts/protocol";
import { useCallback } from "react";
import { type InlineEdit, useInlineEdit } from "@/components/ui/use-inline-edit";
import type { ContextCreateKind } from "./context-create-kind";
import {
  entryNameStemEnd,
  storedDocumentName,
  validateContextEntryName,
} from "./context-entry-name";
import { useEntryActions } from "./entry-drag/entry-actions";

export type UseRenameEntryFormOptions = {
  projectId: string;
  entryId: string;
  currentName: string;
  row?: NamedRow;
  address?: AddressParts;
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
  address,
  kind,
  list,
  onDone,
}: UseRenameEntryFormOptions): RenameEntryForm {
  const actions = useEntryActions(projectId);
  const storeName = (typed: string) => storedDocumentName(typed, row, address);

  const select = useCallback(
    (input: HTMLInputElement) => {
      const end =
        row?.filetype === "source" ? currentName.length : entryNameStemEnd(currentName, row);
      input.setSelectionRange(0, end);
    },
    [currentName, row],
  );

  return useInlineEdit({
    initial: currentName,
    unchanged: currentName,
    validate: (draft) => validateContextEntryName(draft, kind, storeName),
    onCommit: (typed) => {
      const stored = kind === "file" ? storeName(typed) : null;
      if (stored && !stored.ok) throw new Error(stored.message);
      const name = stored?.name ?? typed;
      if (name !== currentName)
        (list ? actions.inList(list) : actions.holding(entryId).list).rename(
          entryId,
          name,
          stored?.filename.filetype ?? undefined,
        );
      onDone();
    },
    onCancel: onDone,
    select,
  });
}
