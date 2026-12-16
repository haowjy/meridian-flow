import { t } from "@lingui/core/macro";
import { Search, X } from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { Button } from "@/components/ui/button";
import {
  dropdownGroupLabelClass,
  dropdownMenuSeparatorClass,
  dropdownRowVariants,
} from "@/components/ui/dropdown-presentation";
import { handleListKeys } from "@/components/ui/list-keys";
import { withRowNote } from "@/components/ui/marks";
import { useSettledSearch } from "@/components/ui/search-field";
import { ScrollContainerProvider } from "@/components/ui/virtual-list";
import { cn } from "@/lib/utils";

/** Menus show their search row once the list would scroll (~10 rows). */
export const MENU_SEARCH_THRESHOLD = 10;

const CURRENT_PICKER_ITEM_SELECTOR = [
  '[aria-current="true"]:not(:disabled)',
  '[aria-current="page"]:not(:disabled)',
  '[aria-checked="true"]:not(:disabled)',
  '[data-selected="true"]:not(:disabled)',
].join(", ");

export function focusPickerOnOpen(container: HTMLElement | null | undefined) {
  if (!container) return;
  (
    container.querySelector<HTMLElement>("input:not(:disabled)") ??
    container.querySelector<HTMLElement>(CURRENT_PICKER_ITEM_SELECTOR) ??
    container.querySelector<HTMLElement>("[data-list-item]:not(:disabled)") ??
    container.querySelector<HTMLElement>("button:not(:disabled)")
  )?.focus();
}

export function Picker({
  label,
  busy,
  onEscape,
  className,
  ref,
  children,
}: {
  label?: string;
  busy?: boolean;
  onEscape?: () => void;
  className?: string;
  ref?: Ref<HTMLDivElement>;
  children: ReactNode;
}) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (onEscape && event.key === "Escape" && event.currentTarget.contains(event.target as Node)) {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return;
    }
    handleListKeys(event);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: fieldset intrinsic sizing breaks the bounded results scrollport.
    <div
      ref={ref}
      role="group"
      aria-label={label}
      aria-busy={busy}
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-1.5", className)}
      onKeyDown={handleKeyDown}
    >
      {children}
    </div>
  );
}

/** A `PickerSearch` that reports its text once typing pauses, like `SettledSearchField`. */
export function SettledPickerSearch({
  value,
  onSettle,
  ...search
}: Omit<Parameters<typeof PickerSearch>[0], "value" | "onChange"> & {
  value: string | null;
  onSettle: (value: string | null) => void;
}) {
  const [text, setText] = useSettledSearch(value, onSettle);
  return <PickerSearch {...search} value={text} onChange={setText} />;
}

export function PickerSearch({
  ref,
  value,
  onChange,
  label,
  disabled,
  onSubmit,
  count,
  hasMore,
  action,
}: {
  ref?: Ref<HTMLInputElement>;
  value: string;
  onChange: (value: string) => void;
  label: string;
  disabled?: boolean;
  onSubmit?: () => void;
  /** When set, the search row appears once the list exceeds MENU_SEARCH_THRESHOLD (or has more pages or a query). */
  count?: number;
  hasMore?: boolean;
  action?: ReactNode;
}) {
  // Once shown, the row stays while the menu is open: a filtered or cleared list must not
  // unmount the input that holds focus.
  const shown = useRef(false);
  if (count === undefined || count > MENU_SEARCH_THRESHOLD || hasMore || value)
    shown.current = true;
  if (!shown.current) return null;
  return (
    <div className="-mx-1.5 -mt-1.5 flex shrink-0 items-center gap-1 border-b border-border-subtle px-1.5 py-1">
      <div className="relative min-w-0 flex-1 text-muted-foreground">
        <Search
          className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <input
          data-list-item
          ref={ref}
          type="search"
          value={value}
          disabled={disabled}
          aria-label={label}
          placeholder={label}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={
            onSubmit
              ? (event) => {
                  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  onSubmit();
                }
              : undefined
          }
          className="focus-ring h-8 w-full min-w-0 rounded-md bg-transparent pr-7 pl-8 text-sm text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:opacity-50 coarse:h-11 coarse:pr-11 [&::-webkit-search-cancel-button]:appearance-none"
        />
        {value && !disabled ? (
          <button
            type="button"
            aria-label={t`Clear search`}
            title={t`Clear search`}
            onClick={(event) => {
              onChange("");
              event.currentTarget.parentElement?.querySelector("input")?.focus();
            }}
            className="focus-ring absolute top-1/2 right-1 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground coarse:right-0 coarse:size-11"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        ) : null}
      </div>
      {action}
    </div>
  );
}

export function PickerSeparator({ className }: { className?: string }) {
  return <hr className={cn("shrink-0 border-0", dropdownMenuSeparatorClass, className)} />;
}

export function PickerResults({
  bound = "popover",
  stale = false,
  className,
  children,
}: {
  bound?: "popover" | "fill";
  stale?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const revealed = useRef(false);
  // A picker opens with its current row in view; rows may arrive after the list mounts.
  useLayoutEffect(() => {
    if (!scroller || revealed.current) return;
    const current = scroller.querySelector<HTMLElement>("[aria-current]");
    if (!current) return;
    revealed.current = true;
    const row = current.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    if (row.top < box.top || row.bottom > box.bottom) {
      const currentTop = scroller.scrollTop + row.top - box.top;
      const currentBottom = currentTop + row.height;
      const maxScroll = Math.max(0, scroller.scrollHeight - box.height);
      const desired = Math.max(0, Math.min(maxScroll, currentTop - (box.height - row.height) / 2));
      // Snap to a row top so the top visible row isn't sliced in half under the search hairline.
      const candidates = [0];
      for (const el of scroller.querySelectorAll<HTMLElement>("[data-list-row]")) {
        const top = scroller.scrollTop + el.getBoundingClientRect().top - box.top;
        if (top <= maxScroll) candidates.push(top);
      }
      const fitting = candidates.filter(
        (top) => top <= currentTop && top + box.height >= currentBottom,
      );
      if (fitting.length > 0) {
        let best = fitting[0];
        let bestDist = Math.abs(best - desired);
        for (const top of fitting) {
          const dist = Math.abs(top - desired);
          if (dist < bestDist) {
            bestDist = dist;
            best = top;
          }
        }
        scroller.scrollTop = best;
      } else {
        scroller.scrollTop = desired;
      }
    }
  });
  return (
    <div
      ref={setScroller}
      className={cn(
        "app-scroll flex flex-col gap-1 transition-opacity",
        bound === "popover" ? "max-h-72" : "min-h-0 flex-1",
        stale && "opacity-60",
        className,
      )}
    >
      <ScrollContainerProvider value={scroller}>{children}</ScrollContainerProvider>
    </div>
  );
}

export function PickerSection({
  label,
  state,
  children,
}: {
  label?: string;
  state?: ReactNode;
  children?: ReactNode;
}) {
  const list = <ul className="flex flex-col gap-0.5">{children}</ul>;
  if (!label && !state) return list;
  return (
    <section aria-label={label}>
      {label ? <h3 className={dropdownGroupLabelClass}>{label}</h3> : null}
      {state}
      {list}
    </section>
  );
}

export function PickerRow({
  ref,
  checked,
  onSelect,
  note,
  className,
  children,
}: {
  ref?: Ref<HTMLButtonElement>;
  checked?: boolean;
  onSelect: () => void;
  note?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Button
      data-list-item
      ref={ref}
      role={checked === undefined ? undefined : "radio"}
      aria-checked={checked}
      variant="ghost"
      className={cn(
        dropdownRowVariants({ selected: checked ?? false }),
        "[&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      onClick={onSelect}
    >
      {withRowNote(children, note)}
    </Button>
  );
}
