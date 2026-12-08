import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Plus, X } from "lucide-react";
import { type KeyboardEvent, useId, useMemo, useRef, useState } from "react";
import { handleEditorUndoKeyDown } from "@/core/properties/use-synced-text-field";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import {
  filterSuggestions,
  MobileSuggestionSheet,
  PropertySuggestionPopover,
} from "./PropertySuggestionPopover";

export function PropertyListField({
  editor,
  fieldKey,
  values,
  suggestions = [],
  editable,
  held,
  inputRef,
  onCommit,
  onExitDown,
  onExitEscape,
}: {
  editor: Editor;
  fieldKey: string;
  values: readonly (string | number | boolean)[];
  suggestions?: readonly string[];
  editable: boolean;
  held: boolean;
  inputRef?: (el: HTMLInputElement | null) => void;
  onCommit: (next: (string | number | boolean)[]) => boolean;
  onExitDown?: () => void;
  onExitEscape?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetQuery, setSheetQuery] = useState("");
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const phoneSheet = usePhoneSheet();

  const existingSet = useMemo(() => new Set(values.map((item) => String(item))), [values]);
  const filtered = useMemo(
    () => filterSuggestions(suggestions, draft, existingSet),
    [draft, existingSet, suggestions],
  );
  const boundedIndex = filtered.length > 0 ? Math.min(activeIndex, filtered.length - 1) : 0;

  const addItem = (raw: string) => {
    if (!editable || held) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (existingSet.has(trimmed)) {
      setDraft("");
      setOpen(false);
      return;
    }
    const ok = onCommit([...values, trimmed]);
    if (ok) {
      setDraft("");
      setActiveIndex(0);
    }
  };

  const removeAt = (index: number) => {
    if (!editable || held) return;
    onCommit(values.filter((_, i) => i !== index));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (open && filtered.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((current) => (current + 1) % filtered.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((current) => (current - 1 + filtered.length) % filtered.length);
        return;
      }
      if (event.key === "Enter" && filtered[boundedIndex] && draft.trim() === "") {
        event.preventDefault();
        addItem(filtered[boundedIndex]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        return;
      }
    }

    if (event.key === "Enter" || event.key === ",") {
      const candidate =
        event.key === "Enter" && open && filtered.length > 0 && draft.trim().length > 0
          ? (filtered.find((item) => item.toLowerCase() === draft.trim().toLowerCase()) ?? draft)
          : draft;
      if (candidate.trim()) {
        event.preventDefault();
        addItem(candidate);
        return;
      }
    }

    if (event.key === "Backspace" && draft === "" && values.length > 0) {
      event.preventDefault();
      removeAt(values.length - 1);
      return;
    }

    if (event.key === "ArrowDown" && onExitDown) {
      event.preventDefault();
      onExitDown();
      return;
    }

    if (event.key === "Escape") {
      event.preventDefault();
      if (draft) setDraft("");
      else onExitEscape?.();
      return;
    }

    if (draft === "") {
      handleEditorUndoKeyDown(editor, event, false);
    }
  };

  const bindRef = (el: HTMLInputElement | null) => {
    localInputRef.current = el;
    inputRef?.(el);
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 py-0.5">
      {values.map((item, index) => {
        const label = String(item);
        return (
          <span
            key={`${label}-${index}`}
            className="inline-flex max-w-full items-center gap-0.5 rounded-md bg-ink-fill px-2 py-0.5 text-xs leading-4 text-foreground"
          >
            <span className="truncate">{label}</span>
            {editable ? (
              <button
                type="button"
                disabled={held}
                aria-label={t`Remove ${label} from ${fieldKey}`}
                onClick={() => removeAt(index)}
                className="focus-ring -mr-0.5 grid size-4 shrink-0 place-items-center rounded-xs text-muted-foreground hover:bg-ink-fill-strong hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
              >
                <X aria-hidden className="size-3" />
              </button>
            ) : null}
          </span>
        );
      })}

      {editable ? (
        phoneSheet ? (
          <>
            <button
              type="button"
              disabled={held}
              aria-label={t`Add item to ${fieldKey}`}
              onClick={() => {
                setSheetQuery("");
                setSheetOpen(true);
              }}
              className="focus-ring inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-xs text-muted-foreground hover:bg-ink-fill hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus aria-hidden className="size-3" />
              <span>{t`Add`}</span>
            </button>
            <MobileSuggestionSheet
              open={sheetOpen}
              onOpenChange={setSheetOpen}
              title={fieldKey}
              placeholder={t`Add item`}
              suggestions={suggestions}
              exclude={existingSet}
              query={sheetQuery}
              onQueryChange={setSheetQuery}
              onSelect={addItem}
            />
          </>
        ) : (
          <PropertySuggestionPopover
            open={open}
            onOpenChange={setOpen}
            items={filtered}
            activeIndex={boundedIndex}
            onSelect={(picked) => {
              addItem(picked);
              localInputRef.current?.focus();
            }}
            onHoverIndex={setActiveIndex}
            listboxId={listboxId}
          >
            <input
              ref={bindRef}
              type="text"
              value={draft}
              readOnly={held}
              role="combobox"
              aria-expanded={open && filtered.length > 0}
              aria-controls={open && filtered.length > 0 ? listboxId : undefined}
              aria-activedescendant={
                open && filtered.length > 0 ? `${listboxId}-${boundedIndex}` : undefined
              }
              aria-label={t`Add item to ${fieldKey}`}
              placeholder={values.length === 0 ? t`Add item…` : ""}
              onFocus={() => setOpen(true)}
              onBlur={() => {
                if (draft.trim()) addItem(draft);
                setOpen(false);
              }}
              onChange={(event) => {
                setDraft(event.target.value);
                setActiveIndex(0);
                setOpen(true);
              }}
              onKeyDown={handleKeyDown}
              className={cn(
                "focus-ring h-6 min-w-16 flex-1 rounded-sm border border-transparent bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 hover:border-border-subtle focus:border-border focus:bg-card",
              )}
            />
          </PropertySuggestionPopover>
        )
      ) : null}
    </div>
  );
}
