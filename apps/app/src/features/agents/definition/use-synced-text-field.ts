import type { Editor } from "@tiptap/core";
import {
  handleEditorUndoKeyDown,
  useSyncedTextField as useGenericSyncedTextField,
} from "@/core/properties/use-synced-text-field";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { FieldChange } from "./field-write";
import type { WriteField } from "./use-field-write";

export const handleDefinitionUndoKeyDown = handleEditorUndoKeyDown;

export function useSyncedTextField<El extends HTMLInputElement | HTMLTextAreaElement>(args: {
  editor: Editor;
  read: (reading: ReadableDefinitionReading) => string;
  changes: (latest: ReadableDefinitionReading, next: string) => FieldChange[];
  value: string;
  write: WriteField;
  onUnaddressable?: (unaddressable: boolean) => void;
}) {
  return useGenericSyncedTextField<El, ReadableDefinitionReading, FieldChange[]>(args);
}
