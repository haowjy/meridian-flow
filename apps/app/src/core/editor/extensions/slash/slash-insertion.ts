import { HEADING_LEVELS, type HeadingLevel, nestNodes } from "@meridian/prosemirror-schema";
import type { ChainedCommands, Editor, JSONContent, Range } from "@tiptap/core";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { Selection } from "@tiptap/pm/state";

import { anchorRange } from "../../anchors";
import { defaultDiagramProvider } from "../../diagrams";
import { acceptsInlineImage } from "../../images";
import { engageObject } from "../../objects";
import { replaceBlock } from "../block-type";
import { inlineCommentDisplayKey, requestInlineCommentReveal } from "../comment-conversion";
import { addPropertyToTransaction } from "../Frontmatter";
import { afterList } from "../nesting";
import type { SlashCommandCatalog, SlashCommandId, SlashCommandItem } from "./slash-catalog";

const TABLE_COLUMNS = 3;
const TABLE_ROWS = 3;

type SlashBlock = {
  node: JSONContent;
  caret: "inside" | "after";
  revealComment?: boolean;
};

type SlashInsertion =
  | ({ strategy: "block" } & SlashBlock)
  | { strategy: "toggle"; toggle: SlashToggle }
  | { strategy: "image" }
  | { strategy: "property" };

type SlashToggle = (chain: ChainedCommands) => ChainedCommands;

const emptyParagraph: JSONContent = { type: "paragraph" };

function tableRow(cell: "table_header" | "table_cell"): JSONContent {
  return {
    type: "table_row",
    content: Array.from({ length: TABLE_COLUMNS }, () => ({
      type: cell,
      content: [emptyParagraph],
    })),
  };
}

function block(
  node: JSONContent,
  caret: "inside" | "after" = "inside",
  revealComment?: boolean,
): SlashInsertion {
  return { strategy: "block", node, caret, revealComment };
}

function toggle(apply: SlashToggle): SlashInsertion {
  return { strategy: "toggle", toggle: apply };
}

const SLASH_INSERTIONS: Record<SlashCommandId, SlashInsertion> = {
  ...(Object.fromEntries(
    HEADING_LEVELS.map((level) => [
      `heading-${level}`,
      toggle((chain) => chain.toggleHeadingLevel({ level })),
    ]),
  ) as Record<`heading-${HeadingLevel}`, SlashInsertion>),
  "bullet-list": toggle((chain) => chain.toggleListKind("bullet")),
  "numbered-list": toggle((chain) => chain.toggleListKind("ordered")),
  "task-list": toggle((chain) => chain.toggleTaskList()),
  quote: toggle((chain) => chain.toggleQuote()),
  divider: block({ type: "horizontal_rule" }, "after"),
  table: block({
    type: "table",
    content: [
      tableRow("table_header"),
      ...Array.from({ length: TABLE_ROWS - 1 }, () => tableRow("table_cell")),
    ],
  }),
  diagram: diagramInsertion(),
  code: block({ type: "code_block" }),
  comment: block({ type: "comment_block", attrs: { syntax: "html" } }, "inside", true),
  image: { strategy: "image" },
  property: { strategy: "property" },
};

function diagramInsertion(): SlashInsertion {
  const provider = defaultDiagramProvider();
  return block({
    type: "code_block",
    attrs: { language: provider.language },
    content: [{ type: "text", text: provider.starterSource }],
  });
}

type SlashTarget =
  | { mode: "convert"; pos: number; block: SlashBlock }
  | { mode: "insert-after"; pos: number; node: PMNode; block: SlashBlock }
  | { mode: "inline"; pos: number }
  | { mode: "toggle"; toggle: SlashToggle }
  | { mode: "property" };

function slashTarget(doc: PMNode, pos: number, insertion: SlashInsertion): SlashTarget | null {
  if (insertion.strategy === "image") return inlineImageTarget(doc, pos);
  if (insertion.strategy === "property") {
    return doc.type.schema.nodes.frontmatter ? { mode: "property" } : null;
  }
  if (insertion.strategy === "toggle") {
    return doc.resolve(pos).parent.type.name === "paragraph"
      ? { mode: "toggle", toggle: insertion.toggle }
      : null;
  }
  return blockTarget(doc, pos, insertion);
}

function inlineImageTarget(doc: PMNode, pos: number): SlashTarget | null {
  return acceptsInlineImage(doc, pos) ? { mode: "inline", pos } : null;
}

function blockTarget(doc: PMNode, pos: number, block: SlashBlock): SlashTarget | null {
  const type = doc.type.schema.nodes[block.node.type as string];
  const $pos = doc.resolve(pos);
  const depth = $pos.depth;
  if (!type || depth === 0) return null;

  const index = $pos.index(depth - 1);
  const convertible =
    $pos.parent.type.name === "paragraph" &&
    $pos.parent.content.size === 0 &&
    $pos.node(depth - 1).canReplaceWith(index, index + 1, type);
  if (convertible) return { mode: "convert", pos: $pos.before(depth), block };

  const node = doc.type.schema.nodeFromJSON(block.node);
  const floor = cellFloor($pos);
  for (let level = depth; level > floor; level -= 1) {
    const parent = $pos.node(level - 1);
    if (level === depth) {
      const siblings = parent.children;
      const landing = afterList(nestNodes(siblings), index, node);
      let after = $pos.start(level - 1);
      for (let i = 0; i <= landing.last; i += 1) after += siblings[i].nodeSize;
      if (parent.canReplaceWith(landing.last + 1, landing.last + 1, type)) {
        return { mode: "insert-after", pos: after, node: landing.node, block };
      }
      continue;
    }
    const insertIndex = $pos.indexAfter(level - 1);
    if (parent.canReplaceWith(insertIndex, insertIndex, type)) {
      return { mode: "insert-after", pos: $pos.after(level), node, block };
    }
  }
  return null;
}

function cellFloor($pos: ResolvedPos): number {
  for (let level = $pos.depth; level >= 1; level -= 1) {
    const role = $pos.node(level).type.spec.tableRole;
    if (role === "cell" || role === "header_cell") return level;
  }
  return 0;
}

export function applySlashCommand(
  editor: Editor,
  range: Range,
  item: SlashCommandItem,
  catalog: SlashCommandCatalog,
): boolean {
  // Decided against the document the delete will produce, and decided BEFORE
  // anything is dispatched: TipTap dispatches a chain's transaction even when
  // one of its commands declines, so resolving the target inside the chain
  // would let a decline eat the trigger text and insert nothing in its place.
  // A decline therefore costs the writer nothing — not even the `/` they typed.
  const deleted = editor.state.tr.delete(range.from, range.to);
  const at = deleted.mapping.map(range.from);
  const target = slashTarget(deleted.doc, at, SLASH_INSERTIONS[item.id]);
  if (!target) return false;

  if (target.mode === "toggle") {
    return target.toggle(editor.chain().focus().deleteRange(range)).run();
  }

  if (target.mode === "property") {
    return editor
      .chain()
      .focus()
      .deleteRange(range)
      .command(({ tr, dispatch }) => !dispatch || addPropertyToTransaction(tr))
      .run();
  }

  if (target.mode === "inline") {
    const consumed = editor.chain().focus().deleteRange(range).run();
    if (!consumed) return false;
    catalog.requestImageUpload(anchorRange(editor.state, { from: at, to: at }));
    return true;
  }

  const start = target.pos;
  const applied = editor
    .chain()
    .focus()
    .deleteRange(range)
    .command(({ tr, dispatch }) => {
      if (!dispatch) return true;
      const made =
        target.mode === "convert" ? editor.schema.nodeFromJSON(target.block.node) : target.node;
      if (target.mode === "convert") replaceBlock(tr, start, made, target.block.node.attrs ?? {});
      else tr.insert(start, made);
      if (target.block.revealComment) tr.setMeta(inlineCommentDisplayKey, { expand: start });
      landCaret(tr, start, tr.doc.nodeAt(start)?.nodeSize ?? made.nodeSize, target.block.caret);
      return true;
    })
    .run();

  if (applied) {
    if (target.block.revealComment) requestInlineCommentReveal(editor);
    openNewObject(editor, start);
  }
  return applied;
}

function openNewObject(editor: Editor, pos: number) {
  const landed = editor.state.doc.nodeAt(pos);
  if (landed) engageObject(editor, { node: landed, pos }, "created");
}

function landCaret(tr: Transaction, start: number, size: number, caret: "inside" | "after") {
  const end = start + size;
  const forwardFrom = caret === "inside" ? start + 1 : end;
  const found = Selection.findFrom(tr.doc.resolve(forwardFrom), 1, true);

  // The teleport rule holds for the caret too. A forward search from the end
  // of a cell's last block finds the NEXT cell's text, and a divider asked for
  // in a cell would walk the writer into a cell they never touched. A landing
  // outside the cell reads as "nothing ahead", and the fallback paragraph
  // below is the line to keep typing on — inside the cell.
  const $start = tr.doc.resolve(start);
  const floor = cellFloor($start);
  const escaped = found !== null && floor > 0 && found.from > $start.end(floor);

  if (found && !escaped) {
    tr.setSelection(found).scrollIntoView();
    return;
  }

  const paragraph = tr.doc.type.schema.nodes.paragraph?.createAndFill();
  if (!paragraph) return;
  tr.insert(end, paragraph);
  const landing = Selection.findFrom(tr.doc.resolve(end), 1, true);
  if (landing) tr.setSelection(landing).scrollIntoView();
}
