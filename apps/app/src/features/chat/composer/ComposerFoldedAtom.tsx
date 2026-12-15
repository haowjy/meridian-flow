import { composerFoldedNodeSpec } from "@meridian/prosemirror-schema";
import { mergeAttributes, Node } from "@tiptap/core";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import { ChevronRight } from "lucide-react";
import {
  type ComposerFoldedAttrs,
  parseClipboardFolded,
} from "@/client/chat-submissions/composer-document";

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

export function ComposerFoldedAtom({ node }: NodeViewProps) {
  const folded = node.attrs as ComposerFoldedAttrs;
  return (
    <NodeViewWrapper
      as="span"
      className="inline-block max-w-full align-baseline"
      contentEditable={false}
    >
      <span
        data-composer-folded-chip=""
        title={folded.summary}
        className="inline-flex max-w-full items-center gap-1 rounded-md border border-border-subtle bg-ink-fill px-2 py-0.5 text-xs font-medium text-foreground"
      >
        <span className="truncate">{folded.summary}</span>
        <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
      </span>
    </NodeViewWrapper>
  );
}
