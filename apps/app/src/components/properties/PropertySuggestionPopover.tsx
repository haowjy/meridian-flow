import { t } from "@lingui/core/macro";
import { Plus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useMemo, useState } from "react";
import { ListRow } from "@/components/ui/list-row";
import { PhoneSheet } from "@/components/ui/phone-shell";
import { Picker, PickerResults, PickerSearch } from "@/components/ui/picker";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { usePhoneSheet } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";

export function filterSuggestions(
  suggestions: readonly string[],
  query: string,
  exclude?: ReadonlySet<string>,
): string[] {
  const needle = query.trim().toLowerCase();
  const matches: string[] = [];
  for (const item of suggestions) {
    if (exclude?.has(item)) continue;
    if (needle && !item.toLowerCase().includes(needle)) continue;
    matches.push(item);
    if (matches.length >= 24) break;
  }
  return matches;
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

export function PropertySuggestionPopover({
  open,
  onOpenChange,
  items,
  activeIndex,
  onSelect,
  onHoverIndex,
  listboxId,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly string[];
  activeIndex: number;
  onSelect: (value: string) => void;
  onHoverIndex: (index: number) => void;
  listboxId: string;
  children: ReactNode;
}) {
  const phoneSheet = usePhoneSheet();
  const showPopover = !phoneSheet && open && items.length > 0;

  return (
    <Popover open={showPopover} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>{children}</PopoverAnchor>
      <PopoverContent
        align="start"
        side="bottom"
        sideOffset={4}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        className="w-56 max-h-52 overflow-y-auto p-1"
      >
        <div id={listboxId} role="listbox" className="flex flex-col gap-0.5">
          {items.map((item, index) => (
            <button
              key={item}
              id={`${listboxId}-${index}`}
              type="button"
              role="option"
              aria-selected={index === activeIndex}
              tabIndex={-1}
              onMouseDown={(event) => {
                event.preventDefault();
                onSelect(item);
              }}
              onMouseEnter={() => onHoverIndex(index)}
              className={cn(
                "flex w-full items-center rounded-sm px-2 py-1.5 text-left text-xs text-foreground transition-colors",
                index === activeIndex ? "bg-ink-fill-strong" : "hover:bg-ink-fill",
              )}
            >
              <span className="truncate">{item}</span>
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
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
