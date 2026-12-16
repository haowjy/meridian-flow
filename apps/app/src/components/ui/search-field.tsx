import { t } from "@lingui/core/macro";
import { Search, X } from "lucide-react";
import { type Ref, useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function SearchField({
  ref,
  value,
  onChange,
  label,
  placeholder,
  disabled,
  onSubmit,
  onDismiss,
  listItem,
  size = "default",
  className,
}: {
  ref?: Ref<HTMLInputElement>;
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  onSubmit?: () => void;
  onDismiss?: () => void;
  listItem?: boolean;
  size?: "default" | "xs";
  className?: string;
}) {
  const compact = size === "xs";
  const showClear = !disabled && (Boolean(value) || Boolean(onDismiss));
  return (
    <div
      className={cn(
        "relative min-w-0 rounded-md bg-ink-fill text-muted-foreground transition-colors hover:bg-ink-fill-strong/70 focus-within:bg-ink-fill focus-within:ring-1 focus-within:ring-focus focus-within:ring-inset",
        className,
      )}
    >
      <Search
        className={cn(
          "pointer-events-none absolute top-1/2 -translate-y-1/2 text-muted-foreground",
          compact ? "left-1.5 size-3.5" : "left-2 size-4",
        )}
        aria-hidden
      />
      <Input
        data-list-item={listItem || undefined}
        ref={ref}
        type="search"
        value={value}
        disabled={disabled}
        aria-label={label}
        placeholder={placeholder ?? label}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={
          onSubmit || onDismiss
            ? (event) => {
                if (event.nativeEvent.isComposing) return;
                if (onSubmit && event.key === "Enter") {
                  event.preventDefault();
                  onSubmit();
                } else if (onDismiss && event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  onDismiss();
                }
              }
            : undefined
        }
        className={cn(
          compact
            ? "h-6 pr-6 pl-6.5 text-xs coarse:h-11 coarse:pr-11 coarse:pl-8"
            : "h-8 pr-7 pl-8 coarse:h-11 coarse:pr-11",
          "[&::-webkit-search-cancel-button]:appearance-none",
          "border-transparent focus-visible:border-transparent",
        )}
      />
      {showClear ? (
        <button
          type="button"
          aria-label={onDismiss ? t`Close search` : t`Clear search`}
          title={onDismiss ? t`Close search` : t`Clear search`}
          onClick={(event) => {
            if (onDismiss) {
              onDismiss();
            } else {
              onChange("");
              event.currentTarget.parentElement?.querySelector("input")?.focus();
            }
          }}
          className={cn(
            "focus-ring absolute top-1/2 flex -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:text-foreground coarse:size-11 coarse:right-0",
            compact ? "right-0.5 size-5" : "right-1 size-6",
          )}
        >
          <X aria-hidden className={compact ? "size-3" : "size-3.5"} />
        </button>
      ) : null}
    </div>
  );
}

export function SettledSearchField({
  value,
  onSettle,
  ...field
}: Omit<Parameters<typeof SearchField>[0], "value" | "onChange"> & {
  value: string | null;
  onSettle: (value: string | null) => void;
}) {
  const [text, setText] = useSettledSearch(value, onSettle);
  return <SearchField {...field} value={text} onChange={setText} />;
}

export function useSettledSearch(
  settled: string | null,
  onSettle: (value: string | null) => void,
): [string, (text: string) => void] {
  const [text, setText] = useState(settled ?? "");
  const lastSettled = useRef(settled ?? "");
  useEffect(() => {
    if ((settled ?? "") !== lastSettled.current) {
      lastSettled.current = settled ?? "";
      setText(settled ?? "");
    }
  }, [settled]);
  useEffect(() => {
    const next = text.trim();
    const timer = window.setTimeout(
      () => {
        lastSettled.current = next;
        onSettle(next || null);
      },
      next ? 200 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [text, onSettle]);
  return [text, setText];
}
