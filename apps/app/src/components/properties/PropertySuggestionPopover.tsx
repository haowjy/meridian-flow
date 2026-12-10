import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Plus } from "lucide-react";
import {
  type InputHTMLAttributes,
  type KeyboardEvent,
  useCallback,
  useId,
  useMemo,
  useState,
} from "react";
import { ListRow } from "@/components/ui/list-row";
import { PhoneSheet } from "@/components/ui/phone-shell";
import { Picker, PickerResults, PickerSearch } from "@/components/ui/picker";
import { SuggestionMenu, type SuggestionMenuRow } from "@/features/editor/chrome";
import { usePhoneSheet } from "@/hooks/use-phone-shell";

const MAX_SUGGESTIONS = 24;

export function filterSuggestions(
  suggestions: readonly string[],
  query: string,
  exclude?: ReadonlySet<string>,
): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    const matches: string[] = [];
    for (const item of suggestions) {
      if (exclude?.has(item)) continue;
      matches.push(item);
      if (matches.length >= MAX_SUGGESTIONS) break;
    }
    return matches;
  }
  const prefix: string[] = [];
  const contains: string[] = [];
  for (const item of suggestions) {
    if (exclude?.has(item)) continue;
    const lower = item.toLowerCase();
    if (lower.startsWith(needle)) {
      prefix.push(item);
      if (prefix.length >= MAX_SUGGESTIONS) break;
    } else if (contains.length < MAX_SUGGESTIONS && lower.includes(needle)) {
      contains.push(item);
    }
  }
  return prefix.length >= MAX_SUGGESTIONS
    ? prefix
    : [...prefix, ...contains.slice(0, MAX_SUGGESTIONS - prefix.length)];
}

export type SuggestionInputKeyState = {
  highlighted: string | undefined;
  showing: boolean;
  close: () => void;
  resetHighlight: () => void;
};

type BaseInputProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "onChange" | "onKeyDown" | "onSelect" | "role"
>;

export function PropertySuggestionInput({
  editor,
  value,
  onChange,
  suggestions,
  exclude,
  onSelect,
  initiallyOpen = false,
  listboxLabel,
  inputRef,
  onKeyDown,
  onFocus,
  onBlur,
  onClick,
  ...inputProps
}: BaseInputProps & {
  editor: Editor;
  value: string;
  onChange: (next: string) => void;
  suggestions: readonly string[];
  exclude?: ReadonlySet<string>;
  onSelect: (picked: string) => void;
  initiallyOpen?: boolean;
  listboxLabel: string;
  inputRef?: (el: HTMLInputElement | null) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>, state: SuggestionInputKeyState) => void;
}) {
  const listboxId = useId();
  const phoneSheet = usePhoneSheet();
  const [inputEl, setInputEl] = useState<HTMLInputElement | null>(null);
  const [open, setOpen] = useState(initiallyOpen);
  const [activeIndex, setActiveIndex] = useState(-1);

  const items = useMemo(
    () => filterSuggestions(suggestions, value, exclude),
    [exclude, suggestions, value],
  );
  const showing = !phoneSheet && open && items.length > 0;
  // Nothing is highlighted until arrow keys move into the list, so Enter keeps typed text by default.
  const active = showing && activeIndex < items.length ? activeIndex : -1;
  const highlighted = active >= 0 ? items[active] : undefined;

  const rows = useMemo<readonly SuggestionMenuRow[]>(
    () =>
      items.map((item, index) => ({
        key: String(index),
        content: <span className="truncate text-xs">{item}</span>,
      })),
    [items],
  );

  const bindRef = useCallback(
    (el: HTMLInputElement | null) => {
      setInputEl(el);
      inputRef?.(el);
    },
    [inputRef],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (showing && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      event.stopPropagation();
      const last = items.length - 1;
      if (event.key === "ArrowDown") setActiveIndex(active >= last ? 0 : active + 1);
      else setActiveIndex(active <= 0 ? last : active - 1);
      return;
    }
    if (event.key === "Escape") {
      setOpen(false);
    }
    onKeyDown?.(event, {
      highlighted,
      showing,
      close: () => setOpen(false),
      resetHighlight: () => setActiveIndex(-1),
    });
  };

  return (
    <>
      <input
        {...inputProps}
        ref={bindRef}
        type="text"
        value={value}
        role="combobox"
        aria-expanded={showing}
        onFocus={(event) => {
          setOpen(true);
          onFocus?.(event);
        }}
        onClick={(event) => {
          setOpen(true);
          onClick?.(event);
        }}
        onBlur={(event) => {
          setOpen(false);
          onBlur?.(event);
        }}
        onChange={(event) => {
          setActiveIndex(-1);
          setOpen(true);
          onChange(event.target.value);
        }}
        onKeyDown={handleKeyDown}
      />
      <SuggestionMenu
        editor={editor}
        typingElement={inputEl}
        id={listboxId}
        open={showing && inputEl !== null}
        label={listboxLabel}
        anchorRect={inputEl ? () => inputEl.getBoundingClientRect() : null}
        rows={rows}
        activeIndex={active}
        onActivate={setActiveIndex}
        onChoose={(index) => {
          const picked = items[index];
          if (picked !== undefined) {
            setOpen(false);
            setActiveIndex(-1);
            onSelect(picked);
          }
        }}
        onDismiss={() => setOpen(false)}
        returnFocus={false}
        side="bottom"
        className="w-56 min-w-36 max-w-[var(--radix-popover-content-available-width)] [&_.meridian-suggestion-menu]:max-h-40"
      />
    </>
  );
}

export function MobileSuggestionSheet({
  open,
  onOpenChange,
  title,
  placeholder,
  suggestions,
  exclude,
  query,
  onQueryChange,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  placeholder: string;
  suggestions: readonly string[];
  exclude?: ReadonlySet<string>;
  query: string;
  onQueryChange: (next: string) => void;
  onSelect: (value: string) => void;
}) {
  const items = useMemo(
    () => filterSuggestions(suggestions, query, exclude),
    [exclude, query, suggestions],
  );
  const trimmed = query.trim();
  const canCreate = Boolean(trimmed) && !exclude?.has(trimmed) && !items.includes(trimmed);

  return (
    <PhoneSheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={title}
      closeLabel={t`Close`}
    >
      <div className="app-scroll flex min-h-0 flex-1 flex-col px-2 pb-4 pt-1">
        <Picker>
          <PickerSearch value={query} onChange={onQueryChange} label={placeholder} />
          <PickerResults>
            {canCreate ? (
              <li>
                <ListRow
                  density="menu"
                  icon={Plus}
                  title={t`Add "${trimmed}"`}
                  onOpen={() => {
                    onSelect(trimmed);
                    onOpenChange(false);
                  }}
                />
              </li>
            ) : null}
            {items.map((item) => (
              <li key={item}>
                <ListRow
                  density="menu"
                  title={item}
                  onOpen={() => {
                    onSelect(item);
                    onOpenChange(false);
                  }}
                />
              </li>
            ))}
          </PickerResults>
        </Picker>
      </div>
    </PhoneSheet>
  );
}
