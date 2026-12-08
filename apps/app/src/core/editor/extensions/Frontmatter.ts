import { t } from "@lingui/core/macro";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import { documentNodes } from "@meridian/prosemirror-schema";
import { Node as TiptapNode } from "@tiptap/core";
import { type EditorState, NodeSelection, Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

const { attrs: _attrs, ...structure } = documentNodes.frontmatter;
const metadataAttrs = Object.fromEntries(
  Object.entries(documentNodes.frontmatter.attrs)
    .filter(([name]) => name !== "id")
    .map(([name, attr]) => [name, { ...attr, rendered: false }]),
);

const SVG_NS = "http://www.w3.org/2000/svg";

function createChevron(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute(
    "class",
    "h-3 w-3 shrink-0 transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none",
  );
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "m9 18 6-6-6-6");
  svg.append(path);
  return svg;
}

function keyPreview(text: string): string {
  const read = readFrontmatter(text);
  return read.readable ? read.entries.map((entry) => entry.key).join(", ") : "";
}

function isAtStartOfFirstBodyBlock(
  state: EditorState,
  view: EditorView,
  direction: "up" | "left",
): boolean {
  const first = state.doc.firstChild;
  if (first?.type.name !== "frontmatter") return false;
  const { selection } = state;
  const afterFrontmatter = first.nodeSize;
  if (selection instanceof NodeSelection) return selection.from === afterFrontmatter;
  if (!selection.empty) return false;
  const { $head } = selection;
  if ($head.pos < afterFrontmatter || $head.index(0) !== 1) return false;
  for (let depth = 1; depth < $head.depth; depth++) {
    if ($head.index(depth) !== 0) return false;
  }
  if ($head.parentOffset === 0) return true;
  return direction === "up" && view.endOfTextblock("up");
}

export const Frontmatter = TiptapNode.create({
  name: "frontmatter",
  ...structure,

  addAttributes: () => metadataAttrs,

  parseHTML: () => [{ tag: "pre[data-frontmatter]", preserveWhitespace: "full" }],

  renderHTML: ({ HTMLAttributes }) => ["pre", { ...HTMLAttributes, "data-frontmatter": "" }, 0],

  addKeyboardShortcuts() {
    const enterCollapsed = (direction: "up" | "left") => () => {
      const { state, view } = this.editor;
      const dom = view.nodeDOM(0);
      if (!(dom instanceof HTMLDetailsElement) || dom.open) return false;
      if (!isAtStartOfFirstBodyBlock(state, view, direction)) return false;
      const first = state.doc.firstChild;
      if (first?.type.name !== "frontmatter") return false;
      // Open before dispatching so ProseMirror places the DOM caret inside visible content.
      dom.open = true;
      view.dispatch(
        state.tr.setSelection(TextSelection.create(state.doc, first.nodeSize - 1)).scrollIntoView(),
      );
      return true;
    };

    return {
      ArrowUp: enterCollapsed("up"),
      ArrowLeft: enterCollapsed("left"),
    };
  },

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("details");
      dom.open = false;
      dom.className = "group mb-4 rounded-md border border-border-subtle bg-ink-fill/50";
      if (typeof node.attrs.id === "string") dom.dataset.blockId = node.attrs.id;

      const summary = document.createElement("summary");
      summary.contentEditable = "false";
      summary.className =
        "flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 text-xs select-none text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden";

      const label = document.createElement("span");
      label.className = "shrink-0 font-medium";
      label.textContent = t`Properties`;

      const keys = document.createElement("span");
      keys.className = "min-w-0 truncate font-normal text-muted-foreground/80 group-open:hidden";

      let lastText = node.textContent;
      const syncKeys = (text: string) => {
        const names = keyPreview(text);
        keys.textContent = names;
        keys.hidden = names.length === 0;
      };
      syncKeys(lastText);

      summary.append(createChevron(), label, keys);

      const contentDOM = document.createElement("pre");
      contentDOM.className =
        "max-h-60 overflow-y-auto border-t border-border-subtle px-3 py-2 font-mono text-xs text-foreground";
      dom.append(summary, contentDOM);

      return {
        dom,
        contentDOM,
        update(updatedNode) {
          if (updatedNode.type !== node.type) return false;
          if (typeof updatedNode.attrs.id === "string") dom.dataset.blockId = updatedNode.attrs.id;
          else delete dom.dataset.blockId;
          const nextText = updatedNode.textContent;
          if (nextText !== lastText) {
            lastText = nextText;
            syncKeys(nextText);
          }
          return true;
        },
        stopEvent: (event) => event.target instanceof Node && summary.contains(event.target),
        ignoreMutation: (mutation) =>
          (mutation.type === "attributes" && mutation.target === dom) ||
          (mutation.target instanceof Node && summary.contains(mutation.target)),
      };
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        view: () => ({
          update(view, before) {
            const selection = view.state.selection;
            if (
              selection.eq(before.selection) ||
              selection.$head.parent.type.name !== "frontmatter"
            )
              return;
            const dom = view.nodeDOM(0);
            if (dom instanceof HTMLDetailsElement) dom.open = true;
          },
        }),
      }),
    ];
  },
});
