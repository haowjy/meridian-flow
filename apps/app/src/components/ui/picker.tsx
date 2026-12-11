import { type KeyboardEvent, type ReactNode, type Ref, useState } from "react";

import { dropdownGroupLabelClass } from "@/components/ui/dropdown-presentation";
import { handleListKeys } from "@/components/ui/list-keys";
import { SearchField } from "@/components/ui/search-field";
import { ScrollContainerProvider } from "@/components/ui/virtual-list";
import { cn } from "@/lib/utils";

export function Picker({
  label,
  busy,
  onEscape,
  ref,
  children,
}: {
  label?: string;
  busy?: boolean;
  onEscape?: () => void;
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
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      onKeyDown={handleKeyDown}
    >
      {children}
    </div>
  );
}

export function PickerSearch({
  action,
  ...props
}: Omit<Parameters<typeof SearchField>[0], "listItem" | "className"> & {
  action?: ReactNode;
}) {
  if (!action) return <SearchField {...props} listItem className="shrink-0" />;
  return (
    <div className="flex shrink-0 items-center gap-2">
      <SearchField {...props} listItem className="min-w-0 flex-1" />
      {action}
    </div>
  );
}

export function PickerResults({
  bound = "popover",
  stale = false,
  children,
}: {
  bound?: "popover" | "fill";
  stale?: boolean;
  children: ReactNode;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  return (
    <div
      ref={setScroller}
      className={cn(
        "app-scroll flex flex-col gap-1 transition-opacity",
        bound === "popover" ? "max-h-72" : "min-h-0 flex-1",
        stale && "opacity-60",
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
