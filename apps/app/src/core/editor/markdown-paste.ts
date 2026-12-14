/**
 * The markdown door for clipboard text.
 *
 * Everything in a Meridian document is markdown, so text arriving on the
 * clipboard is read as the document it describes rather than the characters it
 * contains: a writer, or the AI relay they are working with, who pastes
 * headings, lists, fences, tables and links gets headings, lists, fences,
 * tables and links. `@meridian/markup`'s `markdownCodec` is the same GFM parser
 * the wire uses, so nothing here has to know what markdown looks like. Pasted
 * `[[Name]]` parses as text here. The wikilink paste extension, where it is
 * mounted, contributes a parse extension that keeps an escaped `\[[` visible
 * to its transform, which spells it out again (`links/WikilinkPasteExtension.ts`).
 *
 * `markdownCodec` and not `mdxCodec`: the clipboard carries text from anywhere,
 * and MDX reads `<` and `{` as syntax. Fiction contains both.
 *
 * The door only opens when it has something to offer. ProseMirror's own
 * plain-text paste already produces paragraphs of literal text, so a parse that
 * amounts to those same paragraphs is declined and the default runs instead:
 * ordinary pasted prose never takes a detour through a parser that could
 * re-spell it. `markdownPasteAddsStructure` is that decision, made on the
 * parsed blocks rather than on a guess about the raw text.
 */

import { markdownCodec, mdxCodec, type SerializedBlock } from "@meridian/markup";
import { isBodyText } from "@meridian/prosemirror-schema";
import { Extension } from "@tiptap/core";
import {
  Fragment,
  type Node as PMNode,
  type ResolvedPos,
  type Schema,
  Slice,
} from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorProps } from "@tiptap/pm/view";

import type { PluggableList } from "unified";

import { clipboardLinkScope } from "./links";
import { wikilinkPasteParsePlugins } from "./links/editor";

export function markdownPasteAddsStructure(blocks: readonly PMNode[]): boolean {
  return blocks.some((block) => !isBodyText(block) || carriesInlineStructure(block));
}

export function markdownClipboardParser(
  schema?: Schema,
  remarkPlugins: () => PluggableList = () => [],
): NonNullable<EditorProps["clipboardTextParser"]> {
  return (text, $context, plain, view) => {
    if (plain) return defaultPlainTextPaste();

    let blocks: readonly PMNode[];
    try {
      blocks = markdownCodec({
        schema: schema ?? view.state.schema,
        remarkPlugins: remarkPlugins(),
      }).parse(text).blocks;
    } catch {
      return defaultPlainTextPaste();
    }

    const meaningful = blocks.filter(isMeaningfulBlock);
    if (!markdownPasteAddsStructure(meaningful)) return defaultPlainTextPaste();

    const only = meaningful.length === 1 ? meaningful[0] : undefined;
    if (only && isBodyText(only)) return new Slice(Fragment.from(only), 1, 1);

    if (!canHostBlocks($context)) return defaultPlainTextPaste();

    return new Slice(Fragment.fromArray([...meaningful]), 0, 0);
  };
}

function carriesInlineStructure(block: PMNode): boolean {
  let found = false;
  block.descendants((node) => {
    if (found) return false;
    if (!node.isText || node.marks.length > 0) found = true;
    return !found;
  });
  return found;
}

function isMeaningfulBlock(block: PMNode): boolean {
  return !(isBodyText(block) && block.childCount === 0);
}

function canHostBlocks($context: ResolvedPos): boolean {
  for (let depth = $context.depth; depth >= 0; depth -= 1) {
    if ($context.node(depth).type.spec.code) return false;
  }
  return true;
}

function defaultPlainTextPaste(): Slice {
  // ProseMirror treats undefined as “use the default plain-text parser”, but
  // its TypeScript signature only permits Slice. Keep the runtime contract.
  return undefined as unknown as Slice;
}

export const markdownClipboardSerializer: NonNullable<EditorProps["clipboardTextSerializer"]> = (
  copied,
  view,
) => {
  const schema = view.state.schema;
  let content = copied.content;
  // A cell selection's slice is open around its table. The text codec needs the enclosing
  // blocks too; throwing here also prevents ProseMirror from copying the parallel HTML slice.
  if (content.firstChild?.type.spec.tableRole === "row") {
    if (content.childCount === 1 && content.firstChild.childCount === 1) {
      content = content.firstChild.firstChild?.content ?? Fragment.empty;
    } else {
      content = Fragment.from(schema.nodes.table.create(null, content));
    }
  }
  const blocks: PMNode[] = [];
  if (content.firstChild?.isInline) {
    blocks.push(schema.nodes.paragraph.create(null, content));
  } else {
    content.forEach((node) => {
      blocks.push(node);
    });
  }
  const links = clipboardLinkScope(view.state);
  const markdown = markdownCodec({ schema });
  // A figure or a component has no Markdown form, and a copy that throws
  // here loses the whole clipboard, the HTML a rich paste reads included.
  let entries: SerializedBlock[];
  try {
    entries = markdown.serializeBlocks(blocks, links);
  } catch {
    entries = mdxCodec({ schema }).serializeBlocks(blocks, links);
  }
  return entries.map((entry) => entry.gap + entry.body).join("");
};

const markdownClipboardKey = new PluginKey("markdownClipboard");

export const MarkdownClipboardExtension = Extension.create({
  name: "markdownClipboard",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: markdownClipboardKey,
        props: {
          clipboardTextParser: markdownClipboardParser(undefined, () =>
            wikilinkPasteParsePlugins(editor),
          ),
          clipboardTextSerializer: markdownClipboardSerializer,
        },
      }),
    ];
  },
});
