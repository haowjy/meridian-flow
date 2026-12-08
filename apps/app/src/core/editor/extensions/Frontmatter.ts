import { t } from "@lingui/core/macro";
import { documentNodes } from "@meridian/prosemirror-schema";
import { Node } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";

const { attrs: _attrs, ...structure } = documentNodes.frontmatter;
const metadataAttrs = Object.fromEntries(
  Object.entries(documentNodes.frontmatter.attrs)
    .filter(([name]) => name !== "id")
    .map(([name, attr]) => [name, { ...attr, rendered: false }]),
);

export const Frontmatter = Node.create({
  name: "frontmatter",
  ...structure,

  addAttributes: () => metadataAttrs,

  parseHTML: () => [{ tag: "pre[data-frontmatter]", preserveWhitespace: "full" }],

  renderHTML: ({ HTMLAttributes }) => ["pre", { ...HTMLAttributes, "data-frontmatter": "" }, 0],

  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("details");
      dom.open = false;
      dom.className = "mb-4 rounded-md border border-border-subtle bg-ink-fill/50";
      if (typeof node.attrs.id === "string") dom.dataset.blockId = node.attrs.id;
      const summary = document.createElement("summary");
      summary.contentEditable = "false";
      summary.className =
        "cursor-pointer select-none px-3 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground";
      summary.textContent = t`Properties`;
      const contentDOM = document.createElement("pre");
      contentDOM.className =
        "max-h-60 overflow-y-auto border-t border-border-subtle px-3 py-2 font-mono text-xs text-foreground";
      dom.append(summary, contentDOM);
      return {
        dom,
        contentDOM,
        stopEvent: (event) => event.target === summary,
        ignoreMutation: (mutation) => mutation.type === "attributes" && mutation.target === dom,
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
