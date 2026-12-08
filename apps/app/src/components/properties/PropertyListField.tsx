import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Plus } from "lucide-react";
import { type KeyboardEvent, useCallback, useId, useMemo, useRef, useState } from "react";
import { Chip } from "@/components/ui/chip";
import { handleEditorUndoKeyDown } from "@/core/properties/use-synced-text-field";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import {
  filterSuggestions,
  MobileSuggestionSheet,
  PropertySuggestionMenu,
  useSuggestionList,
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
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetQuery, setSheetQuery] = useState("");
  const [inputEl, setInputEl] = useState<HTMLInputElement | null>(null);
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const phoneSheet = usePhoneSheet();
  // Tags read as tags; any other list reads as plain words, as in Obsidian.
  const isTags = fieldKey === "tags";

  const existingSet = useMemo(() => new Set(values.map((item) => String(item))), [values]);
  const filtered = useMemo(
    () => filterSuggestions(suggestions, draft, existingSet),
    [draft, existingSet, suggestions],
  );
  const list = useSuggestionList(filtered);

  const addItem = (raw: string) => {
    if (!editable || held) return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    if (existingSet.has(trimmed)) {
      setDraft("");
      list.setOpen(false);
      return;
    }
    if (onCommit([...values, trimmed])) {
      setDraft("");
      list.setActiveIndex(-1);
    }
  };

  const removeAt = (index: number) => {
    if (!editable || held) return;
    onCommit(values.filter((_, i) => i !== index));
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (list.moveHighlight(event)) return;
    if (event.key === "Escape" && list.showing) {
      event.preventDefault();
      list.setOpen(false);
      return;
    }

    if (event.key === "Enter" || event.key === ",") {
      const candidate = (event.key === "Enter" && list.highlighted) || draft;
      if (candidate.trim()) {
        event.preventDefault();
        addItem(candidate);
        list.setOpen(false);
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

  const bindRef = useCallback(
    (el: HTMLInputElement | null) => {
      localInputRef.current = el;
      setInputEl(el);
      inputRef?.(el);
    },
    [inputRef],
  );

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1 py-0.5">
      {values.map((item, index) => {
        const label = String(item);
        return (
          <Chip
            key={`${label}-${index}`}
            kind="label"
            className={cn(
              "py-0.5 font-normal",
              isTags
                ? "border-primary/30 bg-primary/12 text-jade-text"
                : "border-transparent bg-transparent px-1 text-foreground",
            )}
            onRemove={editable ? () => removeAt(index) : undefined}
            removeLabel={t`Remove ${label} from ${fieldKey}`}
            removeDisabled={held}
          >
            <span className="truncate">{label}</span>
          </Chip>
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
          <>
            <input
              ref={bindRef}
              type="text"
              value={draft}
              readOnly={held}
              role="combobox"
              aria-expanded={list.showing}
              aria-label={t`Add item to ${fieldKey}`}
              placeholder={values.length === 0 ? t`Add item…` : ""}
              onFocus={() => list.setOpen(true)}
              onClick={() => list.setOpen(true)}
              onBlur={() => {
                if (draft.trim()) addItem(draft);
                list.setOpen(false);
              }}
              onChange={(event) => {
                setDraft(event.target.value);
                list.onQueryChange();
              }}
              onKeyDown={handleKeyDown}
              className={cn(
                "focus-ring h-6 min-w-16 flex-1 rounded-sm border border-transparent bg-transparent px-1.5 text-xs text-foreground placeholder:text-muted-foreground/60 hover:border-border-subtle focus:border-border focus:bg-card",
              )}
            />
            <PropertySuggestionMenu
              editor={editor}
              typingElement={inputEl}
              open={list.open}
              onOpenChange={list.setOpen}
              items={filtered}
              activeIndex={list.activeIndex}
              onSelect={(picked) => {
                addItem(picked);
                localInputRef.current?.focus();
              }}
              onHoverIndex={list.setActiveIndex}
              listboxId={listboxId}
              label={t`Suggestions for ${fieldKey}`}
              side="top"
            />
          </>
        )
      ) : null}
    </div>
  );
}
