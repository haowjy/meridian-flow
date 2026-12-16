import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { useSyncedTextField } from "@/core/properties/use-synced-text-field";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

export const DEFINITION_INPUT_BASE =
  "focus-ring block w-full rounded-md border border-border-subtle bg-background px-2 py-1 text-xs text-foreground placeholder:text-muted-foreground transition-colors focus:border-focus read-only:opacity-80 disabled:cursor-not-allowed disabled:opacity-60";

export function DefinitionNameInput({
  editor,
  value,
  placeholder,
  ariaLabel,
  editable,
  held,
  write,
}: {
  editor: Editor;
  value: string;
  placeholder: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  write: WriteField;
}) {
  const [unaddressable, setUnaddressable] = useState(false);
  const handlers = useSyncedTextField<
    HTMLInputElement,
    ReadableDefinitionReading,
    readonly PropertyChange[]
  >({
    editor,
    read: (reading) => reading.fields.name ?? "",
    changes: (_latest, next) => [{ kind: "set", path: ["name"], value: next }],
    value,
    write,
    onUnaddressable: setUnaddressable,
  });

  return (
    <div>
      <input
        {...handlers}
        type="text"
        defaultValue={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
        readOnly={held}
        disabled={!editable}
        className={cn(DEFINITION_INPUT_BASE, "font-medium max-md:min-h-10 coarse:min-h-10")}
      />
      {unaddressable ? <UnaddressableRowNotice /> : null}
    </div>
  );
}

export function DefinitionDescriptionInput({
  editor,
  value,
  placeholder,
  ariaLabel,
  editable,
  held,
  write,
}: {
  editor: Editor;
  value: string;
  placeholder: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  write: WriteField;
}) {
  const [unaddressable, setUnaddressable] = useState(false);
  const handlers = useSyncedTextField<
    HTMLTextAreaElement,
    ReadableDefinitionReading,
    readonly PropertyChange[]
  >({
    editor,
    read: (reading) => reading.fields.description ?? "",
    changes: (_latest, next) => [{ kind: "set", path: ["description"], value: next }],
    value,
    write,
    onUnaddressable: setUnaddressable,
  });

  return (
    <div>
      <textarea
        {...handlers}
        rows={2}
        defaultValue={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        readOnly={held}
        disabled={!editable}
        className={cn(DEFINITION_INPUT_BASE, "resize-none overflow-hidden leading-relaxed")}
      />
      {unaddressable ? <UnaddressableRowNotice /> : null}
    </div>
  );
}
