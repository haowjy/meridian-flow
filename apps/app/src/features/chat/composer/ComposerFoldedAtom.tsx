import { composerFoldedNodeSpec } from "@meridian/prosemirror-schema";
import { mergeAttributes, Node } from "@tiptap/core";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  type ComposerFoldedAttrs,
  parseClipboardFolded,
} from "@/client/chat-submissions/composer-document";
import { cn } from "@/lib/utils";

export const ComposerFoldedNode = Node.create({
  name: "composerFolded",
  group: composerFoldedNodeSpec.group,
  inline: composerFoldedNodeSpec.inline,
  atom: composerFoldedNodeSpec.atom,
  selectable: composerFoldedNodeSpec.selectable,
  draggable: composerFoldedNodeSpec.draggable,
  addAttributes: () =>
    Object.fromEntries(
      Object.entries(composerFoldedNodeSpec.attrs).map(([key, attr]) => [
        key,
        { default: attr.default, rendered: false },
      ]),
    ),
  parseHTML: () => [
    {
      tag: "span[data-composer-folded]",
      getAttrs: (element) =>
        parseClipboardFolded(
          element instanceof HTMLElement ? element.getAttribute("data-composer-folded") : null,
        ) ?? false,
    },
  ],
  renderText: ({ node }) => (node.attrs as ComposerFoldedAttrs).summary,
  renderHTML: ({ node, HTMLAttributes }) => {
    const value = node.attrs as ComposerFoldedAttrs;
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-composer-folded": JSON.stringify({
          summary: value.summary,
          text: value.text,
        }),
      }),
      value.summary,
    ];
  },
});

export function ComposerFoldedAtom({ node, editor }: NodeViewProps) {
  const folded = node.attrs as ComposerFoldedAttrs;
  const [expanded, setExpanded] = useState(false);
  const chipRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!expanded) return;
    const frame = requestAnimationFrame(() => {
      chipRef.current?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [expanded]);

  return (
    <NodeViewWrapper
      as="span"
      className={cn("max-w-full align-baseline", expanded ? "my-1 block w-full" : "inline-block")}
      contentEditable={false}
    >
      <span
        ref={chipRef}
        data-composer-folded-chip=""
        data-folded-block=""
        data-expanded={expanded ? "" : undefined}
        className={cn(
          "overflow-hidden rounded-md border border-border-subtle",
          expanded ? "block w-full bg-card/70" : "inline-flex max-w-full bg-ink-fill",
        )}
      >
        <button
          type="button"
          data-folded-toggle=""
          aria-expanded={expanded}
          title={folded.summary}
          onMouseDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((open) => !open);
            // Pointer clicks prevent button focus; keep the caret in the composer so Enter sends.
            if (event.detail > 0 && !editor.isDestroyed && !editor.isFocused) {
              editor.commands.focus(undefined, { scrollIntoView: false });
            }
          }}
          className={cn(
            "focus-ring flex items-center gap-1 text-left text-xs font-medium text-foreground transition-colors hover:bg-ink-fill-strong/50",
            expanded ? "w-full justify-between px-2.5 py-1.5" : "max-w-full px-2 py-0.5",
          )}
        >
          <span className="truncate">{folded.summary}</span>
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
            aria-hidden
          />
        </button>
        {expanded ? (
          <span
            data-folded-block-body=""
            className="block max-h-48 overflow-y-auto overscroll-contain border-t border-border-subtle px-2.5 py-2 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground select-text"
          >
            {folded.text}
          </span>
        ) : null}
      </span>
    </NodeViewWrapper>
  );
}
