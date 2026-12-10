import type { Editor } from "@tiptap/core";
import { ChevronRight } from "lucide-react";
import { Fragment, type ReactNode, useCallback, useEffect, useRef, useState } from "react";

import { dropdownPanelClass, dropdownRowVariants } from "@/components/ui/dropdown-presentation";
import { withRowNote } from "@/components/ui/marks";
import { cn } from "@/lib/utils";

import { EditorPopover } from "./EditorPopover";
import { useChromeSuppressed } from "./useEditorChrome";
import "./suggestion-menu.css";

export type SuggestionMenuRow = {
  key: string;
  before?: ReactNode;
  content: ReactNode;
  note?: ReactNode;
  opens?: boolean;
};

export type SuggestionMenuProps = {
  editor: Editor;
  typingElement: HTMLElement | null;
  id: string;
  open: boolean;
  label: string;
  anchorRect: (() => DOMRect | null) | null;
  rows: readonly SuggestionMenuRow[];
  activeIndex: number;
  onActivate: (index: number) => void;
  onChoose: (index: number) => void;
  onDismiss: () => void;
  returnFocus?: false | (() => void);
  header?: ReactNode;
  empty?: ReactNode;
  className?: string;
  side?: "top" | "bottom";
};

type Overflow = "none" | "top" | "bottom" | "both";

export function SuggestionMenu({
  editor,
  typingElement,
  id,
  open,
  label,
  anchorRect,
  rows,
  activeIndex,
  onActivate,
  onChoose,
  onDismiss,
  returnFocus,
  header,
  empty,
  className,
  side = "bottom",
}: SuggestionMenuProps) {
  const suppressed = useChromeSuppressed(editor);
  const shown = open && !suppressed;

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const [overflow, setOverflow] = useState<Overflow>("none");

  const readOverflow = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const above = scroller.scrollTop > 1;
    const below = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
    setOverflow(above && below ? "both" : above ? "top" : below ? "bottom" : "none");
  }, []);

  // Measured from the ref callback, not an effect: Radix mounts the portal's
  // children a commit after `open` flips, so an effect keyed on `open` runs
  // while there is nothing to measure and the fades never appear.
  const attachScroller = useCallback(
    (node: HTMLDivElement | null) => {
      scrollerRef.current = node;
      if (node) readOverflow();
    },
    [readOverflow],
  );

  useEffect(() => {
    if (!shown) return;
    activeRef.current?.scrollIntoView({ block: "nearest" });
    readOverflow();
  }, [shown, activeIndex, rows, readOverflow]);

  const activeKey = rows[activeIndex]?.key;

  useEffect(() => {
    if (!shown || !typingElement) return;
    typingElement.setAttribute("aria-expanded", "true");
    typingElement.setAttribute("aria-controls", id);
    if (activeKey) typingElement.setAttribute("aria-activedescendant", `${id}-${activeKey}`);
    return () => {
      if (typingElement.getAttribute("role") === "combobox") {
        typingElement.setAttribute("aria-expanded", "false");
      } else {
        typingElement.removeAttribute("aria-expanded");
      }
      typingElement.removeAttribute("aria-controls");
      typingElement.removeAttribute("aria-activedescendant");
    };
  }, [id, shown, activeKey, typingElement]);

  const resolvedReturnFocus =
    returnFocus === undefined ? () => typingElement?.focus() : returnFocus;

  return (
    <EditorPopover
      editor={editor}
      id={id}
      open={shown}
      onOpenChange={(next) => {
        if (!next) onDismiss();
      }}
      anchorRect={anchorRect}
      align="start"
      side={side}
      focusOnOpen="prose"
      returnFocus={resolvedReturnFocus}
      onPointerDownOutside={(event) => {
        const target = event.target;
        if (
          typingElement &&
          (typingElement instanceof HTMLInputElement ||
            typingElement instanceof HTMLTextAreaElement) &&
          target instanceof Node &&
          typingElement.contains(target)
        ) {
          event.preventDefault();
        }
      }}
      className={cn(
        dropdownPanelClass,
        "meridian-suggestion-menu-shell min-w-64 p-0 data-[state=closed]:animate-none",
        className,
      )}
    >
      {header ? (
        <div className="border-border-subtle border-b px-2 py-1.5 text-muted-foreground text-xs">
          {header}
        </div>
      ) : null}
      <div
        ref={attachScroller}
        onScroll={readOverflow}
        id={id}
        role="listbox"
        aria-label={label}
        data-overflow={overflow}
        hidden={rows.length === 0 && Boolean(empty)}
        className="meridian-suggestion-menu p-1.5"
      >
        {rows.map((row, index) => {
          const active = index === activeIndex;
          return (
            <Fragment key={row.key}>
              {row.before}
              <button
                type="button"
                role="option"
                id={`${id}-${row.key}`}
                aria-selected={active}
                ref={active ? activeRef : undefined}
                tabIndex={-1}
                className={cn(
                  dropdownRowVariants({ interactive: false }),
                  active && "bg-ink-fill",
                  "cursor-default [&_svg]:text-muted-foreground",
                )}
                onMouseDown={(event) => event.preventDefault()}
                // Pointer movement, not entry: a menu opening under a resting pointer keeps its top row.
                onPointerMove={() => onActivate(index)}
                onClick={() => onChoose(index)}
              >
                {withRowNote(
                  row.content,
                  row.note,
                  row.opens ? <ChevronRight aria-hidden /> : null,
                )}
              </button>
            </Fragment>
          );
        })}
      </div>
      {shown && rows.length === 0 && empty ? <div className="p-1.5">{empty}</div> : null}
    </EditorPopover>
  );
}
