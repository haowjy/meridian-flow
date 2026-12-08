import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { Plus } from "lucide-react";
import { type KeyboardEvent, useMemo, useState } from "react";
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

/**
 * Nothing is highlighted until the arrow keys move into the list, so Enter keeps the typed
 * text unless the writer picked a suggestion.
 */
export function useSuggestionList(items: readonly string[], initiallyOpen = false) {
  const [open, setOpen] = useState(initiallyOpen);
  const [activeIndex, setActiveIndex] = useState(-1);
  const showing = open && items.length > 0;
  const active = showing && activeIndex < items.length ? activeIndex : -1;
  return {
    open,
    setOpen,
    showing,
    activeIndex: active,
    setActiveIndex,
    highlighted: active >= 0 ? items[active] : undefined,
    onQueryChange: () => {
      setActiveIndex(-1);
      setOpen(true);
    },
    /** Moves the highlight on ArrowUp/ArrowDown while the list shows; true when it did. */
    moveHighlight: (event: KeyboardEvent<HTMLElement>): boolean => {
      if (!showing || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return false;
      event.preventDefault();
      const last = items.length - 1;
      if (event.key === "ArrowDown") setActiveIndex(active >= last ? 0 : active + 1);
      else setActiveIndex(active <= 0 ? last : active - 1);
      return true;
    },
  };
}

export function PropertySuggestionMenu({
  editor,
  typingElement,
  open,
  onOpenChange,
  items,
  activeIndex,
  onSelect,
  onHoverIndex,
  listboxId,
  label,
  side = "bottom",
}: {
  editor: Editor;
  typingElement: HTMLElement | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly string[];
  activeIndex: number;
  onSelect: (value: string) => void;
  onHoverIndex: (index: number) => void;
  listboxId: string;
  label: string;
  side?: "top" | "bottom";
}) {
  const phoneSheet = usePhoneSheet();
  const showPopover = !phoneSheet && open && items.length > 0 && typingElement !== null;
  const rows = useMemo<readonly SuggestionMenuRow[]>(
    () =>
      items.map((item, index) => ({
        key: String(index),
        content: <span className="truncate text-xs">{item}</span>,
      })),
    [items],
  );

  return (
    <SuggestionMenu
      editor={editor}
      typingElement={typingElement}
      id={listboxId}
      open={showPopover}
      label={label}
      anchorRect={typingElement ? () => typingElement.getBoundingClientRect() : null}
      rows={rows}
      activeIndex={activeIndex}
      onActivate={onHoverIndex}
      onChoose={(index) => {
        const picked = items[index];
        if (picked !== undefined) onSelect(picked);
      }}
      onDismiss={() => onOpenChange(false)}
      returnFocus={false}
      side={side}
      className="min-w-44 w-56 [&_.meridian-suggestion-menu]:max-h-40"
    />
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
