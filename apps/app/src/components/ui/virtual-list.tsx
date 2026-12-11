import {
  defaultRangeExtractor,
  type PartialKeys,
  type Range,
  useVirtualizer,
  type VirtualItem,
  type Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/react-virtual";
import {
  createContext,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
  useContext,
} from "react";
import { cn } from "@/lib/utils";

const ScrollContainerContext = createContext<RefObject<HTMLDivElement | null> | null>(null);

export function ScrollContainerProvider({
  value,
  children,
}: {
  value: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  return (
    <ScrollContainerContext.Provider value={value}>{children}</ScrollContainerContext.Provider>
  );
}

export function useScrollContainer(): RefObject<HTMLDivElement | null> | null {
  return useContext(ScrollContainerContext);
}

export type UseVirtualListOptions = PartialKeys<
  VirtualizerOptions<HTMLDivElement, Element>,
  "observeElementRect" | "observeElementOffset" | "scrollToFn"
> & {
  /** Row indices kept mounted even when scrolled out of view (e.g. focused, renaming, or open picker). */
  pinnedIndices?: readonly number[];
};

export function useVirtualList({
  pinnedIndices,
  rangeExtractor,
  ...options
}: UseVirtualListOptions): Virtualizer<HTMLDivElement, Element> {
  const customRangeExtractor =
    pinnedIndices && pinnedIndices.length > 0
      ? (range: Range) => {
          const base = (rangeExtractor ?? defaultRangeExtractor)(range);
          const merged = new Set(base);
          for (const index of pinnedIndices) {
            if (index >= 0 && index < options.count) merged.add(index);
          }
          if (merged.size === base.length) return base;
          return [...merged].sort((a, b) => a - b);
        }
      : rangeExtractor;

  const virtualizer = useVirtualizer({
    ...options,
    ...(customRangeExtractor ? { rangeExtractor: customRangeExtractor } : {}),
  });

  // shouldAdjustScrollPositionOnItemSizeChange is an instance property in virtual-core@3.17
  // (an options-object value is silently ignored); use item.end, not item.start, or a straddling
  // row silently re-captures scroll follow.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item: VirtualItem) =>
    item.end <= (options.getScrollElement()?.scrollTop ?? 0);

  return virtualizer;
}

/**
 * Scrolls a virtualized item into view safely even when non-virtualized trailing siblings
 * (such as Uploads below Scratch in a shared PickerResults scroller) follow the list.
 * TanStack Virtual's scrollToIndex(..., { align: "end" }) on the last item jumps to the
 * scrollport's max scroll offset, scrolling past the list into trailing content.
 */
export function scrollVirtualItemIntoView(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  index: number,
  align: "start" | "auto" = "auto",
): void {
  const scroller = virtualizer.options.getScrollElement();
  const item = virtualizer.measurementsCache[index];
  if (!scroller) return;
  if (!item) {
    virtualizer.scrollToIndex(index, { align });
    return;
  }

  const { scrollTop, clientHeight, scrollHeight } = scroller;
  let resolvedAlign: "start" | "end";
  if (align === "auto") {
    if (item.start >= scrollTop && item.end <= scrollTop + clientHeight) return;
    resolvedAlign = item.start < scrollTop ? "start" : "end";
  } else {
    resolvedAlign = align;
  }

  const hasTrailingContent =
    scrollHeight > virtualizer.options.scrollMargin + virtualizer.getTotalSize() + 1;
  if (resolvedAlign === "end" && index === virtualizer.options.count - 1 && hasTrailingContent) {
    virtualizer.scrollToOffset(Math.max(0, item.end - clientHeight), { align: "start" });
    return;
  }

  virtualizer.scrollToIndex(index, { align: resolvedAlign });
}

export type VirtualListProps = Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  ref?: Ref<HTMLDivElement>;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  /** Rendered behind virtualized rows inside the positioned container (e.g. drop target backdrop). */
  backdrop?: ReactNode;
  /** Measure each mounted row with ResizeObserver via virtualizer.measureElement. Defaults to true. */
  measure?: boolean;
  renderItem: (item: VirtualItem) => ReactNode;
};

export function VirtualList({
  ref,
  virtualizer,
  backdrop,
  measure = true,
  renderItem,
  className,
  style,
  ...rest
}: VirtualListProps) {
  const scrollMargin = virtualizer.options.scrollMargin;
  const items = virtualizer.getVirtualItems();
  return (
    <div
      ref={ref}
      {...rest}
      className={cn("relative isolate w-full", className)}
      style={{ ...style, height: virtualizer.getTotalSize() }}
    >
      {backdrop}
      {items.map((item) => (
        <div
          key={item.key}
          data-index={item.index}
          ref={measure ? virtualizer.measureElement : undefined}
          className="absolute inset-x-0 top-0"
          style={{ transform: `translateY(${item.start - scrollMargin}px)` }}
        >
          {renderItem(item)}
        </div>
      ))}
    </div>
  );
}
