import {
  classifyLinkTarget,
  internalClipboardTarget,
  isInternalLinkTarget,
  linkTargetHref,
  normalizeLinkHref,
} from "@meridian/contracts";
import {
  documentMarks,
  HEADING_LEVELS,
  type HeadingLevel,
  isNested,
} from "@meridian/prosemirror-schema";
import {
  type Editor,
  getAttributesFromExtensions,
  getRenderedAttributes,
  isiOS,
  isMacOS,
  type KeyboardShortcutCommand,
  mergeAttributes,
  Node,
} from "@tiptap/core";
import Bold from "@tiptap/extension-bold";
import Code from "@tiptap/extension-code";
import CodeBlockLowlight, {
  type CodeBlockLowlightOptions,
} from "@tiptap/extension-code-block-lowlight";
import HardBreak from "@tiptap/extension-hard-break";
import HorizontalRule from "@tiptap/extension-horizontal-rule";
import Image, { type ImageOptions } from "@tiptap/extension-image";
import Italic from "@tiptap/extension-italic";
import Link from "@tiptap/extension-link";
import Paragraph from "@tiptap/extension-paragraph";
import { Table, TableView } from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import { type Node as ProseMirrorNode, type ResolvedPos, Slice } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection, TextSelection } from "@tiptap/pm/state";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { CodeBlockNodeView } from "../CodeBlockNodeView";
import { FigureNodeView } from "../FigureNodeView";
import { ImageNodeView } from "../images/ImageNodeView";
import { imageDragPreviewPlugin } from "../images/image-drag-preview";
import { IMAGE_WIDTH_ATTRIBUTE } from "../images/image-resize";
import { inlinePictureSource } from "../images/image-workflow";
import { pendingImageSignature, UPLOAD_TOKEN_ATTRIBUTE } from "../images/pending-images";
import {
  clipboardRemoteSource,
  REMOTE_SRC_ATTRIBUTE,
  remotePictureSource,
} from "../images/remote-image";
import { JsxContainerNodeView, JsxLeafNodeView } from "../JsxNodeViews";
import { tablePressPlugin } from "../landing/table-press";
import { clipboardLinkRef, LINK_KEPT_REF_ATTRIBUTE } from "../links/link-clipboard";
import { commitLinkDraft, resolveLinkDraft } from "../links/link-commands";
import { mountedLinks } from "../links/link-storage";
import { drawReferenceAnswer } from "../links/reference-node-view";
import { objectSelectedInDecorations } from "../objects";
import { tableCellSelectionPlugin } from "../table-cell-selection";
import { tableSweepPastePlugin } from "../table-sweep-paste";
import { blockTypeInputRule, setBlockType } from "./block-type";
import {
  activeCodeRun,
  fencedBlockKeymap,
  inlineCodeCursorArrow,
  inlineCodeCursorDecorations,
} from "./code-cursor";
import { getInlineCommentState, inlineCommentDisplayKey } from "./comment-conversion";
import { landSlice } from "./nesting";

type RenderAttrs = Record<string, unknown>;
type JsonRecord = Record<string, unknown>;

function isJsonRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePropsAttr(value: string | null): JsonRecord {
  if (!value) return {};

  try {
    const parsed = JSON.parse(value) as unknown;
    return isJsonRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function renderPropsAttr(value: unknown): string {
  return JSON.stringify(isJsonRecord(value) ? value : {});
}

function tableCellAttributes(parentAttrs: (() => Record<string, unknown>) | undefined) {
  const attrs: Record<string, unknown> = { ...(parentAttrs?.() ?? {}) };
  delete attrs.align;

  return {
    alignment: {
      default: null,
      parseHTML: (element: HTMLElement) => {
        const value = element.style.textAlign;
        return value === "left" || value === "center" || value === "right" ? value : null;
      },
      renderHTML: (attrs: RenderAttrs) =>
        attrs.alignment === "left" || attrs.alignment === "center" || attrs.alignment === "right"
          ? { style: `text-align: ${attrs.alignment}` }
          : {},
    },
    ...attrs,
  };
}

function textLayoutAttributes() {
  return {
    align: {
      default: null,
      parseHTML: (element: HTMLElement) => {
        const value = element.style.textAlign;
        return value === "center" || value === "right" ? value : null;
      },
      renderHTML: (attrs: RenderAttrs) =>
        attrs.align === "center" || attrs.align === "right"
          ? { style: `text-align: ${attrs.align}` }
          : {},
    },
  };
}

// ─── Name-parity renames ────────────────────────────────────────────
// TipTap uses camelCase names; our shared ProseMirror schema uses snake_case.
// These renames are required for the shared schema — node type names
// must match exactly between the server schema and TipTap's schema.

export const MeridianStrong = Bold.extend({
  name: "strong",
});

export const MeridianEm = Italic.extend({
  name: "em",
});

export const MeridianCode = Code.extend({
  name: "code",
  // Runs ahead of AutoPairExtension and MarkdownAutoformatExtension so closing `` ` `` and
  // unified two-step cursor movement own inline `code: true` boundaries cleanly.
  priority: 250,
  excludes: documentMarks.code.excludes,

  addKeyboardShortcuts() {
    const step = (direction: -1 | 1) => {
      const { state, view } = this.editor;
      const hiddenComments = getInlineCommentState(state).display === "hidden";
      return inlineCodeCursorArrow(state, view, direction, {
        hiddenComments,
        onExitComment: (tr, run) => {
          tr.setMeta(inlineCommentDisplayKey, { collapse: run.from });
        },
      });
    };
    const unwrapAtEdge = (edge: "start" | "end") => {
      const { state, view } = this.editor;
      const { $from, empty } = state.selection;
      if (!empty) return false;
      const run = activeCodeRun(state, false);
      if (!run || run.mark.type.name !== this.name) return false;
      const targetPos = edge === "start" ? run.from : run.to;
      if ($from.pos !== targetPos) return false;
      const tr = state.tr.removeMark(run.from, run.to, this.type);
      tr.setSelection(TextSelection.create(tr.doc, targetPos)).setStoredMarks([]);
      view.dispatch(tr);
      return true;
    };
    return {
      ...this.parent?.(),
      ArrowLeft: () => step(-1),
      ArrowRight: () => step(1),
      Backspace: () => unwrapAtEdge("start"),
      Delete: () => unwrapAtEdge("end"),
    };
  },

  addProseMirrorPlugins() {
    const markName = this.name;
    return [
      ...(this.parent?.() ?? []),
      new Plugin({
        key: new PluginKey("meridianCodeCursor"),
        appendTransaction(transactions, oldState, newState) {
          if (!transactions.some((tr) => tr.docChanged)) return null;
          if (!oldState.selection.empty || !newState.selection.empty) return null;
          const { $from } = newState.selection;
          const activeMarks = newState.storedMarks ?? $from.marks();
          if (!activeMarks.some((m) => m.type.name === markName)) return null;
          if (activeCodeRun(newState, false)?.mark.type.name === markName) return null;
          if (activeCodeRun(oldState, false)?.mark.type.name !== markName) return null;
          return newState.tr.setStoredMarks(activeMarks.filter((m) => m.type.name !== markName));
        },
        props: {
          handleTextInput(view, from, to, text) {
            if (text !== "`" || from !== to) return false;
            const run = activeCodeRun(view.state, false);
            if (!run || run.mark.type.name !== markName || from !== run.to) return false;
            view.dispatch(
              view.state.tr
                .setSelection(TextSelection.create(view.state.doc, run.to))
                .setStoredMarks([]),
            );
            return true;
          },
          decorations(state) {
            const hiddenComments = getInlineCommentState(state).display === "hidden";
            return inlineCodeCursorDecorations(state, hiddenComments);
          },
        },
      }),
    ];
  },
});

export const MeridianHardBreak = HardBreak.extend({
  name: "hard_break",
});

export const MeridianHorizontalRule = HorizontalRule.extend({
  name: "horizontal_rule",
});

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    headingLevel: {
      toggleHeadingLevel: (attributes: { level: HeadingLevel | null }) => ReturnType;
    };
  }
}

const unclosed = new WeakMap<Slice, Slice>();

/**
 * ProseMirror lets a pasted node replace the block it lands in, instead of
 * merging into it, when the pasted node type is `defining`. That is a flag on
 * the type, and a heading is no longer a type: closing the slice's open start
 * for a leveled paragraph gives replaceRange the same input a `defining`
 * heading gave it. A list item replaces only an empty line, so a list pasted
 * there keeps its first item. A destination with the same attributes still
 * takes the content in place, as `defining` also lets it.
 */
function closeShapedSlice(slice: Slice, $dest: ResolvedPos): Slice {
  const first = slice.content.firstChild;
  const replaces =
    first?.attrs.level != null ||
    (isNested(first?.attrs.path) && $dest.parent.isTextblock && $dest.parent.content.size === 0);
  if (
    slice.openStart !== 1 ||
    first?.type.name !== "paragraph" ||
    !replaces ||
    first.sameMarkup($dest.parent)
  ) {
    return slice;
  }
  return new Slice(slice.content, 0, slice.openEnd);
}

function shapeForDestination(slice: Slice, $dest: ResolvedPos): Slice {
  return closeShapedSlice(landSlice(slice, $dest), $dest);
}

export function sliceForDestination(slice: Slice, $dest: ResolvedPos): Slice {
  return shapeForDestination(unclosed.get(slice) ?? slice, $dest);
}

const paragraphTag = (node: ProseMirrorNode) =>
  HEADING_LEVELS.includes(node.attrs.level) ? `h${node.attrs.level}` : "p";

export const MeridianParagraph = Paragraph.extend({
  addAttributes() {
    return {
      ...textLayoutAttributes(),
      level: {
        default: null,
        keepOnSplit: false,
        parseHTML: (element: HTMLElement) =>
          HEADING_LEVELS.find((level) => element.tagName === `H${level}`) ?? null,
        renderHTML: () => ({}),
      },
    };
  },

  parseHTML() {
    return [{ tag: "p" }, ...HEADING_LEVELS.map((level) => ({ tag: `h${level}` }))];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [paragraphTag(node), mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0];
  },

  // ProseMirror rebuilds a node whose attributes change. A new id (the binding storing an empty
  // paragraph on its first keystroke, the block-id fixer) would replace the element holding an
  // open IME composition, and the browser commits its raw keys as a stray letter. This view keeps
  // the element and sets the attributes in place; only a change of tag (a level) rebuilds it.
  addNodeView() {
    let attributes: ReturnType<typeof getAttributesFromExtensions> | undefined;
    const rendered = (node: ProseMirrorNode) => {
      attributes ??= getAttributesFromExtensions(this.editor.extensionManager.extensions);
      return mergeAttributes(this.options.HTMLAttributes, getRenderedAttributes(node, attributes));
    };
    return ({ node }) => {
      const tag = paragraphTag(node);
      const dom = document.createElement(tag);
      let shown: Record<string, unknown> = {};
      const show = (next: Record<string, unknown>) => {
        for (const name of Object.keys(shown)) if (!(name in next)) dom.removeAttribute(name);
        for (const [name, value] of Object.entries(next))
          if (value != null && value !== shown[name]) dom.setAttribute(name, String(value));
        shown = next;
      };
      show(rendered(node));
      return {
        dom,
        contentDOM: dom,
        update: (next) => {
          if (next.type !== node.type || paragraphTag(next) !== tag) return false;
          show(rendered(next));
          return true;
        },
      };
    };
  },

  addCommands() {
    return {
      setParagraph:
        () =>
        ({ tr }) =>
          setBlockType(tr, tr.selection.from, tr.selection.to, this.type, { level: null }),
      // Paragraphs only, over every range: a fence or a component under the selection is not a
      // level, and a swept table reports one cell as `from`..`to`.
      toggleHeadingLevel:
        ({ level }) =>
        ({ tr }) => {
          const blocks: number[] = [];
          for (const { $from, $to } of tr.selection.ranges) {
            tr.doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
              if (node.type === this.type) blocks.push(pos);
              return !node.isTextblock;
            });
          }
          const unset =
            level === null ||
            blocks.every((pos) => {
              const node = tr.doc.nodeAt(pos);
              return !!node && node.attrs.level === level;
            });
          const start = tr.steps.length;
          let changed = false;
          for (const pos of blocks) {
            const at = tr.mapping.slice(start).map(pos) + 1;
            if (setBlockType(tr, at, at, this.type, { level: unset ? null : level })) {
              changed = true;
            }
          }
          return changed;
        },
    };
  },

  addKeyboardShortcuts() {
    // TipTap's Backspace clears a first empty block's type only when its node is
    // not named `paragraph`, which now includes headings. The same condition, on
    // every key TipTap's keymap routes to that one handler. Undoing the autoformat
    // rule just applied comes first, and is not ours.
    const clearFirstEmptyLevel: KeyboardShortcutCommand = ({ editor }) =>
      editor.commands.command(({ tr, commands }) => {
        if (editor.can().undoInputRule()) return false;
        const { empty, $anchor } = tr.selection;
        const { parent: block, pos } = $anchor;
        if (!empty || block.type !== this.type || block.attrs.level === null || block.textContent) {
          return false;
        }
        const $parentPos = pos > 0 ? tr.doc.resolve(pos - 1) : $anchor;
        const isolated =
          $parentPos.parent.type.spec.isolating && $parentPos.parent.childCount === 1;
        const atStart = isolated
          ? $anchor.pos - $anchor.parentOffset === pos
          : Selection.atStart(tr.doc).from === pos;
        return atStart && commands.toggleHeadingLevel({ level: null });
      });
    const backspaceKeys = ["Backspace", "Mod-Backspace", "Shift-Backspace"];
    if (isMacOS() || isiOS()) backspaceKeys.push("Ctrl-h", "Alt-Backspace");
    return {
      ...this.parent?.(),
      ...Object.fromEntries(backspaceKeys.map((key) => [key, clearFirstEmptyLevel])),
      ...Object.fromEntries(
        HEADING_LEVELS.map((level) => [
          `Mod-Alt-${level}`,
          () => this.editor.commands.toggleHeadingLevel({ level }),
        ]),
      ),
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          // A paste lands at the selection. A drop is shaped again where it lands
          // (`slice-drop.ts`), from the slice as it was before this ran.
          transformPasted: (slice, view) => {
            const shaped = shapeForDestination(slice, view.state.selection.$from);
            if (shaped !== slice) unclosed.set(shaped, slice);
            return shaped;
          },
        },
      }),
    ];
  },

  addInputRules() {
    return [
      blockTypeInputRule({
        find: /^(#{1,6})\s$/,
        type: this.type,
        getAttributes: (match) => ({ level: match[1]?.length }),
      }),
    ];
  },
});

// A manuscript fence whose language a diagram provider
// claims renders as a diagram and hides its own `<pre>` (the catalog decides
// which, `../diagrams/diagram-providers.ts`); every other language is the fence
// itself, lowlight and all. The hazard that once kept this unregistered — a
// caret in a hidden element silently eating keystrokes — is answered inside the
// view: the source comes back whenever a caret is in it (interaction model §5.2).
export const MeridianCodeBlockLowlight = CodeBlockLowlight.extend<
  CodeBlockLowlightOptions & { plainView?: boolean }
>({
  name: "code_block",

  addOptions() {
    const parent = this.parent?.();
    if (!parent) throw new Error("MeridianCodeBlockLowlight requires CodeBlockLowlight options");
    return { ...parent, plainView: false };
  },

  addNodeView() {
    if (this.options.plainView) return null;
    // In a source document, ProseMirror must see replacement of the entire code DOM.
    return this.editor.schema.nodes.paragraph ? ReactNodeViewRenderer(CodeBlockNodeView) : null;
  },

  addCommands() {
    return {
      setCodeBlock:
        (attributes) =>
        ({ tr }) =>
          setBlockType(tr, tr.selection.from, tr.selection.to, this.type, attributes),
      toggleCodeBlock:
        (attributes) =>
        ({ tr, editor }) => {
          const type = editor.isActive(this.name) ? editor.schema.nodes.paragraph : this.type;
          return (
            !!type &&
            setBlockType(
              tr,
              tr.selection.from,
              tr.selection.to,
              type,
              type === this.type ? attributes : undefined,
            )
          );
        },
    };
  },

  // TipTap's own bindings clear a fence with `clearNodes` and leave it with `exitCode`, and
  // both make their block from defaults: the fence's id and its place in a list or quote go.
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      ...fencedBlockKeymap(this.name, {
        isHidden: (state) => getInlineCommentState(state).display === "hidden",
        unwrap: (editor, blockPos, caret) => {
          if (!editor.schema.nodes.paragraph) return true;
          if (!editor.commands.setParagraph()) return false;
          const node = editor.state.doc.nodeAt(blockPos);
          if (!node) return true;
          const targetPos = caret === "end" ? blockPos + 1 + node.content.size : blockPos + 1;
          editor.view.dispatch(
            editor.state.tr.setSelection(
              TextSelection.create(
                editor.state.doc,
                Math.min(targetPos, editor.state.doc.content.size),
              ),
            ),
          );
          return true;
        },
      }),
    };
  },

  // The fence trigger belongs to `MarkdownAutoformatExtension`, which accepts
  // the whole GFM info string and completes on Enter. Keeping TipTap's narrower
  // rules here would leave two rules racing for the same keystrokes.
  addInputRules() {
    return [];
  },
});

class MeridianTableView extends TableView {
  constructor(...args: ConstructorParameters<typeof TableView>) {
    super(...args);
    this.applyAlignment(args[0]);
  }

  override update(node: ProseMirrorNode): boolean {
    if (!super.update(node)) return false;
    if (!this.hasColumnWidths(node)) {
      for (const column of this.colgroup.children) {
        (column as HTMLElement).style.removeProperty("width");
      }
    }
    this.applyAlignment(node);
    return true;
  }

  private hasColumnWidths(node: ProseMirrorNode): boolean {
    let hasWidth = false;
    node.descendants((child) => {
      if (Array.isArray(child.attrs.colwidth) && child.attrs.colwidth.some(Boolean)) {
        hasWidth = true;
        return false;
      }
      return !hasWidth;
    });
    return hasWidth;
  }

  private applyAlignment(node: ProseMirrorNode) {
    const alignment = node.attrs.align;
    if (alignment === "center" || alignment === "right") {
      this.table.dataset.align = alignment;
      this.table.style.marginLeft = "auto";
      this.table.style.marginRight = alignment === "center" ? "auto" : "0px";
      return;
    }
    delete this.table.dataset.align;
    this.table.style.marginLeft = "";
    this.table.style.marginRight = "";
  }
}

export const MeridianTable = Table.extend({
  name: "table",
  content: "table_row+",

  // Before the parent's, so the sweep-replace paste answers ahead of
  // prosemirror-tables' rectangle overwrite on the same handlePaste ladder.
  // The table press router rides AFTER the parent's for the mirrored reason:
  // a column-resize press must claim first, and the cell-sweep drag must arm
  // its listeners before the router claims an inert padding press.
  addProseMirrorPlugins() {
    return [
      tableSweepPastePlugin(),
      ...(this.parent?.() ?? []),
      tableCellSelectionPlugin(this.editor),
      tablePressPlugin(this.editor),
    ];
  },

  addAttributes() {
    return {
      align: {
        default: null,
        parseHTML: (element) => {
          const value = element.dataset.align;
          return value === "center" || value === "right" ? value : null;
        },
        renderHTML: (attrs) => {
          if (attrs.align === "center") {
            return { "data-align": "center", style: "margin-left: auto; margin-right: auto" };
          }
          if (attrs.align === "right") {
            return { "data-align": "right", style: "margin-left: auto; margin-right: 0" };
          }
          return {};
        },
      },
    };
  },
}).configure({ resizable: true, View: MeridianTableView });

export const MeridianTableRow = TableRow.extend({
  name: "table_row",
  content: "(table_header | table_cell)+",
});

export const MeridianTableHeader = TableHeader.extend({
  name: "table_header",
  content: "block+",

  addAttributes() {
    return tableCellAttributes(this.parent);
  },
});

export const MeridianTableCell = TableCell.extend({
  name: "table_cell",
  content: "block+",

  addAttributes() {
    return tableCellAttributes(this.parent);
  },
});

function pictureSourceAttributes(source: unknown): Record<string, string> {
  const stored = typeof source === "string" ? source : "";
  const src = inlinePictureSource(stored);
  if (src !== null) return { src };
  const remote = remotePictureSource(stored);
  return remote === null ? {} : { [REMOTE_SRC_ATTRIBUTE]: remote };
}

const PICTURE_SOURCE_ATTRIBUTE = {
  default: "",
  parseHTML: (element: HTMLElement) => {
    const picture = element.localName === "img" ? element : element.querySelector("img");
    return (
      clipboardRemoteSource(picture?.getAttribute(REMOTE_SRC_ATTRIBUTE) ?? null) ??
      picture?.getAttribute("src") ??
      ""
    );
  },
  renderHTML: (attrs: Record<string, unknown>) => pictureSourceAttributes(attrs.src),
};

const PICTURE_REF_ATTRIBUTE = {
  default: null,
  rendered: false,
  parseHTML: (element: HTMLElement) => {
    const picture = element.localName === "img" ? element : element.querySelector("img");
    return clipboardLinkRef(picture?.getAttribute(LINK_KEPT_REF_ATTRIBUTE) ?? null);
  },
};

const LINK_MARK_REF_ATTRIBUTE = {
  default: null,
  rendered: false,
  parseHTML: (element: HTMLElement) =>
    clipboardLinkRef(element.getAttribute(LINK_KEPT_REF_ATTRIBUTE)),
};

function externalLinkAttributes(HTMLAttributes: Record<string, unknown>): Record<string, unknown> {
  const target = classifyLinkTarget(String(HTMLAttributes.href ?? ""));
  if (target?.kind !== "external") return { ...HTMLAttributes, href: "" };
  return {
    ...HTMLAttributes,
    href: linkTargetHref(target),
    role: "link",
    tabindex: "0",
    "data-link-kind": "external",
  };
}

function referenceElementAttributes(
  attrs: Record<string, unknown>,
  HTMLAttributes: Record<string, unknown>,
): Record<string, unknown> {
  const href = String(attrs.href ?? "");
  const target = classifyLinkTarget(href);
  if (!target || !isInternalLinkTarget(target)) {
    return { ...HTMLAttributes, href: "" };
  }
  const folder = target.addressKind === "folder";
  return {
    ...HTMLAttributes,
    href: undefined,
    "data-meridian-link": href,
    role: folder ? "button" : "link",
    "aria-haspopup": folder ? "menu" : undefined,
  };
}

export const MeridianLink = Link.extend({
  inclusive: false,

  /**
   * External links only. Replaces TipTap's own renderHTML so an href the
   * classifier does not recognize as external renders with no destination.
   */
  renderHTML({ HTMLAttributes }) {
    return [
      "a",
      mergeAttributes(this.options.HTMLAttributes, externalLinkAttributes(HTMLAttributes)),
      0,
    ];
  },

  addAttributes() {
    return {
      href: { default: "" },
      title: { default: null },
      ref: LINK_MARK_REF_ATTRIBUTE,
    };
  },

  addProseMirrorPlugins() {
    const parent = this.parent?.() ?? [];
    const editor = this.editor;
    return [
      ...parent,
      new Plugin({
        key: new PluginKey("meridianLinkPaste"),
        props: {
          handlePaste: (view, _event, slice) => {
            if (view.state.selection.empty) return false;
            let textContent = "";
            slice.content.forEach((node) => {
              textContent += node.textContent;
            });
            if (!textContent || /\s/.test(textContent)) return false;
            const candidate = /^www\./i.test(textContent)
              ? (normalizeLinkHref(textContent) ?? "")
              : textContent;
            const target = classifyLinkTarget(candidate);
            if (target?.kind !== "external") return false;
            // A pasted address links the selection the way Cmd+K does.
            const draft = resolveLinkDraft(editor);
            return (
              commitLinkDraft(editor, draft, { text: draft.text, href: target.url }) === "applied"
            );
          },
        },
      }),
    ];
  },
}).configure({
  openOnClick: false,
  linkOnPaste: false,

  /**
   * External links stay on the `link` mark; internal links parse into `reference`
   * nodes instead. This also blocks `javascript:` and `data:`.
   */
  isAllowedUri: (uri) => classifyLinkTarget(String(uri ?? ""))?.kind === "external",

  /**
   * Bare-URL autolink stays (§5.5), but it may not swallow the relative
   * spelling: linkify reads `chapter-213.md` as a hostname under the `.md`
   * TLD and would rewrite a project document into an external site. What a
   * writer typed is exactly what the link form normalizes, so ask that.
   */
  shouldAutoLink: (url) => {
    const href = normalizeLinkHref(url);
    return href !== null && classifyLinkTarget(href)?.kind === "external";
  },

  defaultProtocol: "https",

  HTMLAttributes: { target: null, rel: "noopener noreferrer" },
});

export const MeridianReference = Node.create({
  name: "reference",
  inline: true,
  group: "inline pill",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      href: { default: "", rendered: false },
      ref: LINK_MARK_REF_ATTRIBUTE,
      title: { default: null },
      label: { default: "", rendered: false },
    };
  },

  parseHTML() {
    return [
      {
        tag: "[data-meridian-link]",
        getAttrs: (element) => {
          const href = internalClipboardTarget(element.getAttribute("data-meridian-link"));
          if (!href) return false;
          return {
            href,
            ref: clipboardLinkRef(element.getAttribute(LINK_KEPT_REF_ATTRIBUTE)),
            title: element.getAttribute("title"),
            label: element.textContent ?? "",
          };
        },
      },
      {
        tag: "a[href]",
        getAttrs: (element) => {
          const rawHref = element.getAttribute("href");
          const target = rawHref ? classifyLinkTarget(rawHref) : null;
          if (!target || !isInternalLinkTarget(target)) return false;
          return {
            href: linkTargetHref(target),
            ref: clipboardLinkRef(element.getAttribute(LINK_KEPT_REF_ATTRIBUTE)),
            title: element.getAttribute("title"),
            label: element.textContent ?? "",
          };
        },
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return [
      "a",
      mergeAttributes(referenceElementAttributes(node.attrs, HTMLAttributes)),
      String(node.attrs.label ?? ""),
    ];
  },

  addNodeView() {
    const { editor } = this;
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.setAttribute("data-link-chip-slot", "");
      const chip = document.createElement("a");
      dom.appendChild(chip);

      const links = mountedLinks(editor);
      let current = node;

      const applyStatic = (next: ProseMirrorNode) => {
        const href = String(next.attrs.href ?? "");
        const label = String(next.attrs.label ?? "");
        const target = classifyLinkTarget(href);
        if (target && isInternalLinkTarget(target)) {
          chip.setAttribute("data-meridian-link", href);
        } else {
          chip.removeAttribute("data-meridian-link");
        }
        chip.textContent = label;
      };

      applyStatic(node);
      let release = drawReferenceAnswer(chip, node.attrs, links);

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type !== current.type) return false;
          if (updatedNode.eq(current)) return true;
          const sameKey =
            updatedNode.attrs.href === current.attrs.href &&
            updatedNode.attrs.ref === current.attrs.ref &&
            updatedNode.attrs.title === current.attrs.title;
          current = updatedNode;
          applyStatic(updatedNode);
          if (!sameKey) {
            release();
            release = drawReferenceAnswer(chip, updatedNode.attrs, links);
          }
          return true;
        },
        ignoreMutation: () => true,
        destroy() {
          release();
        },
      };
    };
  },

  addKeyboardShortcuts() {
    return {
      ArrowRight: () => {
        const { state } = this.editor;
        const { selection } = state;
        if (!(selection instanceof TextSelection) || !selection.empty) return false;
        const after = selection.$from.nodeAfter;
        if (!after?.type.isInGroup("pill")) return false;
        this.editor.view.dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, selection.from + after.nodeSize)),
        );
        return true;
      },
      ArrowLeft: () => {
        const { state } = this.editor;
        const { selection } = state;
        if (!(selection instanceof TextSelection) || !selection.empty) return false;
        const before = selection.$from.nodeBefore;
        if (!before?.type.isInGroup("pill")) return false;
        this.editor.view.dispatch(
          state.tr.setSelection(TextSelection.create(state.doc, selection.from - before.nodeSize)),
        );
        return true;
      },
    };
  },

  renderText({ node }) {
    return String(node.attrs.label ?? "");
  },

  extendNodeSchema() {
    return {
      leafText: (node: ProseMirrorNode) => String(node.attrs.label ?? ""),
    };
  },
});

export const MeridianImage = Image.extend<ImageOptions & { projectId?: string; owner?: string }>({
  marks: "",

  addOptions() {
    const parent = this.parent?.();
    if (!parent) throw new Error("MeridianImage requires the base image options");
    return { ...parent, projectId: undefined, owner: undefined };
  },

  addAttributes() {
    return {
      src: PICTURE_SOURCE_ATTRIBUTE,
      alt: { default: null },
      title: { default: null },
      uploadToken: UPLOAD_TOKEN_ATTRIBUTE,
      width: IMAGE_WIDTH_ATTRIBUTE,
      ref: PICTURE_REF_ATTRIBUTE,
    };
  },

  parseHTML() {
    return [...(this.parent?.() ?? []), { tag: `img[${REMOTE_SRC_ATTRIBUTE}]` }];
  },

  addProseMirrorPlugins() {
    return [imageDragPreviewPlugin()];
  },

  addNodeView() {
    // A picture in flight never changes its node — its slot is final from the
    // first moment — so the default "re-render when the node changes" would
    // never repaint the progress. The decoration is what changes, and this is
    // the node view asking to hear about it.
    return ReactNodeViewRenderer(ImageNodeView, {
      update: ({ oldNode, newNode, oldDecorations, newDecorations, updateProps }) => {
        if (oldNode.type !== newNode.type) return false;
        if (
          oldNode !== newNode ||
          pendingImageSignature(oldDecorations) !== pendingImageSignature(newDecorations) ||
          objectSelectedInDecorations(oldDecorations) !==
            objectSelectedInDecorations(newDecorations)
        ) {
          updateProps();
        }
        return true;
      },
    });
  },
}).configure({ inline: true, allowBase64: true });

export const MeridianJsxLeaf = Node.create({
  name: "jsx_leaf",
  group: "block",
  content: "text*",
  code: true,

  addAttributes() {
    return {
      name: {
        default: undefined,
        isRequired: true,
        parseHTML: (element) => element.getAttribute("data-name"),
        renderHTML: (attrs) => ({
          "data-name": typeof attrs.name === "string" ? attrs.name : "",
        }),
      },
      props: {
        default: {},
        parseHTML: (element) => parsePropsAttr(element.getAttribute("data-props")),
        renderHTML: (attrs) => ({
          "data-props": renderPropsAttr(attrs.props),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-type='jsx_leaf']" }];
  },

  addNodeView() {
    return ReactNodeViewRenderer(JsxLeafNodeView);
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, { "data-type": "jsx_leaf" }),
      ["span", { "data-role": "jsx-leaf-content" }, 0],
    ];
  },
});

export const MeridianJsxContainer = Node.create({
  name: "jsx_container",
  group: "block",
  content: "block+",

  addAttributes() {
    return {
      name: {
        default: undefined,
        isRequired: true,
        parseHTML: (element) => element.getAttribute("data-name"),
        renderHTML: (attrs) => ({
          "data-name": typeof attrs.name === "string" ? attrs.name : "",
        }),
      },
      props: {
        default: {},
        parseHTML: (element) => parsePropsAttr(element.getAttribute("data-props")),
        renderHTML: (attrs) => ({
          "data-props": renderPropsAttr(attrs.props),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "div[data-type='jsx_container']" }];
  },

  addNodeView() {
    return ReactNodeViewRenderer(JsxContainerNodeView);
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "jsx_container" }), 0];
  },
});

export const MeridianFigure = Node.create<{ projectId?: string; owner?: string }>({
  name: "figure",
  group: "block",
  atom: true,
  defining: true,

  addOptions() {
    return {
      projectId: undefined,
      owner: undefined,
    };
  },

  addAttributes() {
    return {
      src: { default: "", rendered: false },
      alt: { default: null },
      label: { default: null },
      caption: { default: "" },
      uploadToken: UPLOAD_TOKEN_ATTRIBUTE,
      ref: PICTURE_REF_ATTRIBUTE,
    };
  },

  parseHTML() {
    return [
      {
        tag: "figure[data-type='figure']",
        getAttrs: (node) => {
          if (!(node instanceof HTMLElement)) return false;
          const image = node.querySelector("img");
          const caption = node.querySelector("figcaption")?.textContent ?? "";
          return {
            src:
              clipboardRemoteSource(image?.getAttribute(REMOTE_SRC_ATTRIBUTE) ?? null) ??
              image?.getAttribute("src") ??
              "",
            alt: image?.getAttribute("alt"),
            label: node.getAttribute("data-label"),
            caption,
          };
        },
      },
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FigureNodeView);
  },

  renderHTML({ node, HTMLAttributes }) {
    const attrs = HTMLAttributes as RenderAttrs;
    const alt = typeof attrs.alt === "string" ? attrs.alt : null;
    const label = typeof attrs.label === "string" ? attrs.label : null;
    const caption = typeof attrs.caption === "string" ? attrs.caption : "";

    return [
      "figure",
      mergeAttributes(HTMLAttributes, { "data-type": "figure", "data-label": label }),
      ["img", { ...pictureSourceAttributes(node.attrs.src), alt }],
      ["figcaption", caption],
    ];
  },
});

export { CommentBlock } from "./CommentBlock";
export { InlineComment } from "./InlineComment";
