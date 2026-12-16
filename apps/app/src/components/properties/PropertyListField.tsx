import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Plus } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { Chip } from "@/components/ui/chip";
import { isEditorUndoKey } from "@/core/properties/use-synced-text-field";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { MobileSuggestionSheet, PropertySuggestionInput } from "./PropertySuggestionPopover";
import { PROPERTY_FIELD_CLASS } from "./property-field";

export function PropertyListField({
  editor,
  fieldKey,
  values,
  suggestions = [],
  editable,
  held,
  inputRef,
  onCommit,
  onEmptyEnter,
  onEmptyEscape,
}: {
  editor: Editor;
  fieldKey: string;
  values: readonly (string | number | boolean)[];
  suggestions?: readonly string[];
  editable: boolean;
  held: boolean;
  inputRef?: (el: HTMLInputElement | null) => void;
  onCommit: (next: (string | number | boolean)[]) => boolean;
  onEmptyEnter?: () => void;
  onEmptyEscape?: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetQuery, setSheetQuery] = useState("");
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const phoneSheet = usePhoneSheet();
  // Tags read as tags; any other list reads as plain words, as in Obsidian.
  const isTags = fieldKey === "tags";

  const existingSet = useMemo(() => new Set(values.map((item) => String(item))), [values]);

  const addItem = (raw: string): boolean => {
    if (!editable || held) return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    if (existingSet.has(trimmed)) {
      setDraft("");
      return true;
    }
    if (onCommit([...values, trimmed])) {
      setDraft("");
      return true;
    }
    return false;
  };

  const removeAt = (index: number) => {
    if (!editable || held) return;
    onCommit(values.filter((_, i) => i !== index));
  };

  const bindRef = useCallback(
    (el: HTMLInputElement | null) => {
      localInputRef.current = el;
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
            tone={isTags ? "jade" : "neutral"}
            className={cn(
              "py-0.5 font-normal",
              !isTags && "border-transparent bg-transparent px-1 text-foreground",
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
          <PropertySuggestionInput
            editor={editor}
            value={draft}
            onChange={setDraft}
            suggestions={suggestions}
            exclude={existingSet}
            listboxLabel={t`Suggestions for ${fieldKey}`}
            inputRef={bindRef}
            readOnly={held}
            aria-label={t`Add item to ${fieldKey}`}
            placeholder={values.length === 0 ? t`Add item…` : ""}
            onSelect={(picked) => {
              addItem(picked);
              localInputRef.current?.focus();
            }}
            onBlur={() => {
              if (draft.trim()) addItem(draft);
            }}
            onKeyDown={(event, { highlighted, close, resetHighlight }) => {
              if (event.key === "Enter" || event.key === ",") {
                const candidate = (event.key === "Enter" && highlighted) || draft;
                if (candidate.trim()) {
                  event.preventDefault();
                  if (addItem(candidate)) resetHighlight();
                  close();
                  return;
                }
                if (event.key === "Enter" && onEmptyEnter) {
                  event.preventDefault();
                  close();
                  onEmptyEnter();
                  return;
                }
              }
              if (event.key === "Backspace" && draft === "" && values.length > 0) {
                event.preventDefault();
                removeAt(values.length - 1);
                return;
              }
              if (event.key === "Escape") {
                if (draft !== "") {
                  event.preventDefault();
                  event.stopPropagation();
                  setDraft("");
                  return;
                }
                if (onEmptyEscape) {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                  onEmptyEscape();
                  return;
                }
              }
              if (draft !== "" && isEditorUndoKey(event)) {
                event.stopPropagation();
              }
            }}
            className={cn(PROPERTY_FIELD_CLASS, "h-6 min-w-16 flex-1 text-foreground")}
          />
        )
      ) : null}
    </div>
  );
}
