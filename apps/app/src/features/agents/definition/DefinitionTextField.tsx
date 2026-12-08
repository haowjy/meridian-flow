import type { Editor } from "@tiptap/core";
import { type CSSProperties, useState } from "react";
import { FLASH_MS } from "@/core/editor/extensions/agent-edit-flash";
import { useSyncedTextField } from "@/core/properties/use-synced-text-field";
import type { PropertyChange } from "@/core/properties/yaml-write";
import { cn } from "@/lib/utils";
import { UnaddressableRowNotice } from "./DefinitionRow";
import type { ReadableDefinitionReading } from "./definition-reading";
import type { WriteField } from "./use-field-write";

const FLASH_STYLE = { "--agent-flash-ms": `${FLASH_MS}ms` } as CSSProperties;

export const DEFINITION_INPUT_BASE =
  "block rounded-md border border-transparent bg-transparent px-2 py-1 text-foreground placeholder:text-muted-foreground/70 hover:border-border-subtle focus:border-border focus:bg-card focus:outline-2 focus:outline-focus focus:-outline-offset-1 read-only:hover:border-transparent disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:border-transparent";

const INPUT_BASE = cn(DEFINITION_INPUT_BASE, "w-[calc(100%+1rem)] -ml-2");

export function DefinitionNameInput({
  editor,
  value,
  placeholder,
  ariaLabel,
  editable,
  held,
  flashed = false,
  write,
  onRevealKey,
}: {
  editor: Editor;
  value: string;
  placeholder: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  flashed?: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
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
    <div
      data-definition-field="name"
      style={flashed ? FLASH_STYLE : undefined}
      className={cn(flashed && "meridian-agent-flash rounded-md")}
    >
      <input
        {...handlers}
        type="text"
        defaultValue={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={false}
        readOnly={held}
        disabled={!editable}
        className={cn(
          INPUT_BASE,
          "text-lg leading-6 font-semibold tracking-[-0.01em] max-md:min-h-11 coarse:min-h-11",
        )}
      />
      {unaddressable ? <UnaddressableRowNotice onReveal={() => onRevealKey("name")} /> : null}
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
  flashed = false,
  write,
  onRevealKey,
}: {
  editor: Editor;
  value: string;
  placeholder: string;
  ariaLabel: string;
  editable: boolean;
  held: boolean;
  flashed?: boolean;
  write: WriteField;
  onRevealKey: (key: string) => void;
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
    <div
      data-definition-field="description"
      style={flashed ? FLASH_STYLE : undefined}
      className={cn(flashed && "meridian-agent-flash rounded-md")}
    >
      <textarea
        {...handlers}
        rows={1}
        defaultValue={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        readOnly={held}
        disabled={!editable}
        className={cn(INPUT_BASE, "resize-none overflow-hidden text-[0.8125rem] leading-[1.35rem]")}
      />
      {unaddressable ? (
        <UnaddressableRowNotice onReveal={() => onRevealKey("description")} />
      ) : null}
    </div>
  );
}
