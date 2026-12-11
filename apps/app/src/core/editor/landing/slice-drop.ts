import { t } from "@lingui/core/macro";
import { isNested } from "@meridian/prosemirror-schema";
import { Fragment, type Node as PMNode, Slice } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  type Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { canJoin, dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";

import { endUndoStep } from "../editor-history";
import { sliceForDestination } from "../extensions/meridian-extensions";
import { landSlice } from "../extensions/nesting";
import type { DropDoor, DropPlan } from "./drop-plan";
import {
  inlineLanding,
  wordLanding,
  wordNeedsSpaceAfter,
  wordNeedsSpaceBefore,
  wordUnit,
} from "./inline-snap";
import { isTable, isTableCell, type Landing } from "./point-landing";
import { crossesTextblocks, removeRange } from "./range-removal";

type SliceSource = {
  moved: boolean;
  selection: Selection | null;
};

const copyModifier = /Mac/i.test(globalThis.navigator?.platform ?? "") ? "altKey" : "ctrlKey";

/**
 * The drag's source, read from `view.dragging`. ProseMirror keeps the node
 * selection there for its own drop handler but leaves it out of the public
 * type; without it a moved node's deletion would fall back to whatever the
 * document selection happens to be.
 */
export function dragSource(view: EditorView, event: DragEvent): SliceSource {
  const dragging = view.dragging as { node?: NodeSelection } | null;
  return {
    moved: Boolean(dragging) && !event[copyModifier],
    selection: dragging ? (dragging.node ?? view.state.selection) : null,
  };
}

export const sliceDoor: DropDoor = {
  plan({ view }, landing, event) {
    return slicePlan(view, landing, view.dragging?.slice ?? null, dragSource(view, event));
  },
};

export function droppedSlicePlan(
  view: EditorView,
  event: DragEvent,
  slice: Slice,
  landing: Landing,
): DropPlan {
  const source = dragSource(view, event);
  return slicePlan(
    view,
    landing,
    view.dragging ? slice : (reparsedOutsideCode(view, event, landing) ?? slice),
    source,
  );
}

function reparsedOutsideCode(view: EditorView, event: DragEvent, landing: Landing): Slice | null {
  if (landing.kind === "source") return null;
  const raw = view.posAtCoords({ left: event.clientX, top: event.clientY });
  if (!raw || !view.state.doc.resolve(raw.pos).parent.type.spec.code) return null;
  const text = event.dataTransfer?.getData("text/plain");
  if (!text) return null;

  const $landing = view.state.doc.resolve(landing.pos);
  let slice = view.someProp("clipboardTextParser", (parse) => parse(text, $landing, false, view));
  if (!slice) return null;
  view.someProp("transformPasted", (transform) => {
    slice = transform(slice as Slice, view, false);
  });
  return slice;
}

function slicePlan(
  view: EditorView,
  landing: Landing,
  dropped: Slice | null,
  source: SliceSource,
): DropPlan {
  const { state } = view;
  if (!dropped) return { kind: "accept", pos: landing.pos };
  const words = wordUnit(dropped, source.selection);
  const slice = sliceForDestination(
    words ? new Slice(words, 0, 0) : dropped,
    state.doc.resolve(landing.pos),
  );
  if (source.moved && landsInMovedRange(state, landing, source)) return { kind: "refuse" };

  if (landing.kind === "source") {
    let leaves = true;
    slice.content.descendants((node) => {
      if (node.isLeaf && !node.isText && !node.type.spec.linebreakReplacement) leaves = false;
    });
    const text = slice.content.textBetween(0, slice.content.size, "\n", "\n");
    if (!leaves || !text) return { kind: "refuse", hint: t`Can’t put that inside code` };
    const transaction = state.tr;
    removeSource(transaction, source, words !== null);
    const at = transaction.mapping.map(landing.pos);
    transaction.insertText(text, at);
    transaction.setSelection(TextSelection.create(transaction.doc, at, at + text.length));
    const broken = tableRefusal(state, landing.pos, {
      transaction,
      from: at,
      to: at + text.length,
    });
    if (broken) return { kind: "refuse", hint: broken };
    return {
      kind: "accept",
      pos: landing.pos,
      commit: (target) => finish(target, transaction),
    };
  }

  const inline =
    landing.kind !== "inline"
      ? null
      : words
        ? { pos: wordLanding(state.doc, landing.pos), slice }
        : inlineLanding(state.doc, landing.pos, slice);
  const pos = inline
    ? (dropPoint(state.doc, inline.pos, inline.slice) ?? landing.pos)
    : landing.pos;
  const built = sliceDropTransaction(state, pos, inline?.slice ?? slice, source, words !== null);
  if (!built) return { kind: "refuse" };
  const broken = tableRefusal(state, pos, built);
  if (broken) return { kind: "refuse", hint: broken };
  return { kind: "accept", pos, commit: (target) => finish(target, built.transaction) };
}

function finish(view: EditorView, transaction: Transaction): void {
  view.focus();
  transaction.setMeta("uiEvent", "drop");
  endUndoStep(view.state);
  view.dispatch(transaction);
  endUndoStep(view.state);
}

function removeSource(transaction: Transaction, source: SliceSource, words: boolean): void {
  if (!source.moved) return;
  if (source.selection instanceof NodeSelection) source.selection.replace(transaction);
  else if (crossesTextblocks(transaction.selection)) {
    removeRange(transaction, transaction.selection.from, transaction.selection.to);
  } else transaction.deleteSelection();
  if (words && source.selection) {
    closeGap(transaction, transaction.mapping.map(source.selection.from, -1));
  }
}

function landsInMovedRange(state: EditorState, landing: Landing, source: SliceSource): boolean {
  return (source.selection ?? state.selection).ranges.some(
    (range) => landing.pos >= range.$from.pos && landing.pos <= range.$to.pos,
  );
}

type BuiltDrop = { transaction: Transaction; from: number; to: number };

function sliceDropTransaction(
  state: EditorState,
  pos: number,
  slice: Slice,
  source: SliceSource,
  words: boolean,
): BuiltDrop | null {
  if (invisibleBoundaryRange(source.selection)) return null;
  const transaction = state.tr;
  const single =
    slice.openStart === 0 && slice.openEnd === 0 && slice.content.childCount === 1
      ? slice.content.firstChild
      : null;
  removeSource(transaction, source, words);
  const mapped = transaction.mapping.map(pos);
  const beforeInsert = transaction.doc;
  const $mapped = transaction.doc.resolve(mapped);
  const blocks = single ? null : blocksAtLanding($mapped.parent, slice, source.selection);
  let gap = mapped;
  if (blocks && $mapped.parent.isTextblock) {
    if ($mapped.parentOffset === 0) gap = mapped - 1;
    else if ($mapped.parentOffset === $mapped.parent.content.size) gap = mapped + 1;
    else {
      transaction.split(mapped);
      gap = mapped + 1;
    }
  }
  const insertAt = transaction.steps.length;
  if (single) transaction.replaceRangeWith(gap, gap, single);
  else transaction.replaceRange(gap, gap, blocks ? landSlice(blocks.slice, $mapped) : slice);
  if (transaction.doc.eq(beforeInsert)) return null;

  let from = gap;
  let end = gap;
  transaction.mapping.maps[insertAt]?.forEach((_oldFrom, _oldTo, newFrom, newTo) => {
    from = newFrom;
    end = newTo;
  });
  if (
    blocks?.joinsTail &&
    $mapped.parent.isTextblock &&
    $mapped.parentOffset < $mapped.parent.content.size &&
    canJoin(transaction.doc, end)
  ) {
    transaction.join(end);
  }
  from = transaction.mapping.slice(insertAt + 1).map(from, 1);
  end = transaction.mapping.slice(insertAt + 1).map(end, -1);
  if (words) {
    if (wantsSpace(transaction, end)) transaction.insert(end, state.schema.text(" "));
    if (wantsSpace(transaction, from)) {
      transaction.insert(from, state.schema.text(" "));
      from++;
      end++;
    }
  }
  const $landing = transaction.doc.resolve(from);
  if (single && NodeSelection.isSelectable(single) && $landing.nodeAfter?.sameMarkup(single)) {
    transaction.setSelection(new NodeSelection($landing));
  } else {
    transaction.setSelection(TextSelection.between($landing, transaction.doc.resolve(end)));
  }
  return { transaction, from, to: end };
}

// A space goes where moved words meet the text around them only inside a
// paragraph and only when both sides call for one: dragged punctuation or
// Chinese brings its own spacing, and a seam between blocks takes none.
function wantsSpace(transaction: Transaction, at: number): boolean {
  const $at = transaction.doc.resolve(at);
  return $at.parent.isTextblock && wordNeedsSpaceBefore($at) && wordNeedsSpaceAfter($at);
}

// Where moved words or a pill left, the two sides meet with the spacing they
// would get if dropped together: one space between words, none doubled, none
// at a block's ends, before punctuation or inside brackets.
function closeGap(transaction: Transaction, gap: number): void {
  const $gap = transaction.doc.resolve(gap);
  if (!$gap.parent.isTextblock || $gap.parent.type.spec.code) return;
  const before = $gap.nodeBefore?.isText ? ($gap.nodeBefore.text ?? "").slice(-1) : "";
  const after = $gap.nodeAfter?.isText ? ($gap.nodeAfter.text ?? "").slice(0, 1) : "";
  if (before === " " && (after === " " || !wordNeedsSpaceAfter($gap))) {
    transaction.delete(gap - 1, gap);
  } else if (after === " " && !wordNeedsSpaceBefore($gap)) {
    transaction.delete(gap, gap + 1);
  } else if (before !== " " && after !== " " && wantsSpace(transaction, gap)) {
    transaction.insert(gap, transaction.doc.type.schema.text(" "));
  }
}

function invisibleBoundaryRange(selection: Selection | null): boolean {
  if (
    !(selection instanceof TextSelection) ||
    selection.$from.parentOffset !== selection.$from.parent.content.size ||
    selection.$to.parentOffset !== 0
  )
    return false;
  let textblocks = 0;
  let carriesLeaf = false;
  selection.$from.doc.slice(selection.from, selection.to).content.descendants((node) => {
    if (node.isTextblock) textblocks++;
    if (node.isLeaf) carriesLeaf = true;
  });
  return textblocks === 2 && !carriesLeaf;
}

type BlockSlice = { slice: Slice; joinsTail: boolean };

function blocksAtLanding(
  landingBlock: PMNode,
  slice: Slice,
  selection: Selection | null,
): BlockSlice | null {
  const structure =
    selection instanceof TextSelection
      ? selection.$from.doc.slice(selection.from, selection.to)
      : slice;
  let textblocks = 0;
  structure.content.descendants((node) => {
    if (node.isTextblock) textblocks++;
  });
  if (textblocks < 2 || landingBlock.type.spec.code) return null;

  let nodes = structure.content.content.slice();
  let joinsTail = false;
  if (selection instanceof TextSelection) {
    const { $from, $to } = selection;
    if ($from.depth === 1 && $from.parent.isTextblock) {
      if ($from.parentOffset === $from.parent.content.size) nodes.shift();
      else if ($from.parentOffset > 0 && nodes[0]?.isTextblock && !isNested(nodes[0].attrs.path))
        nodes[0] = retype(nodes[0], landingBlock);
    }
    if ($to.depth === 1 && $to.parent.isTextblock) {
      if ($to.parentOffset === 0) nodes.pop();
      else if (
        $to.parentOffset < $to.parent.content.size &&
        nodes.at(-1)?.isTextblock &&
        !isNested(nodes.at(-1)?.attrs.path)
      ) {
        nodes[nodes.length - 1] = retype(nodes.at(-1) as PMNode, landingBlock);
        joinsTail = true;
      }
    }

    const shared = $from.sharedDepth($to.pos);
    let content = Fragment.from(nodes.map(closeNode));
    for (let depth = shared; depth > 0; depth--) {
      const source = $from.node(depth);
      if (isTableCell(source)) break;
      const closed = source.type.createAndFill(source.attrs, content, source.marks);
      if (!closed) break;
      content = Fragment.from(closed);
      if (source.type.spec.group?.split(" ").includes("block")) break;
    }
    nodes = content.content.slice();
  }

  const content = Fragment.from(nodes.map(closeNode));
  if (content.size === 0) return null;
  return { slice: new Slice(content, 0, 0), joinsTail };
}

function retype(node: PMNode, landingBlock: PMNode): PMNode {
  return landingBlock.type.validContent(node.content)
    ? landingBlock.type.create(landingBlock.attrs, node.content, node.marks)
    : node;
}

function closeNode(node: PMNode): PMNode {
  if (node.isLeaf) return node;
  const content = Fragment.from(node.content.content.map(closeNode));
  return node.type.createAndFill(node.attrs, content, node.marks) ?? node;
}

function sameGrid(a: PMNode, b: PMNode): boolean {
  if (a.childCount !== b.childCount) return false;
  for (let row = 0; row < a.childCount; row++) {
    if (a.child(row).childCount !== b.child(row).childCount) return false;
  }
  return true;
}

function tablePartAround(state: EditorState, pos: number): number | null {
  const $pos = state.doc.resolve(pos);
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.spec.tableRole) return $pos.before(depth);
  }
  return null;
}

function tableRefusal(
  before: EditorState,
  pos: number,
  { transaction, from, to }: BuiltDrop,
): string | null {
  const part = tablePartAround(before, pos);
  const inCell = t`Can’t put that in a table cell`;
  let broken: string | null = null;
  before.doc.descendants((node, at) => {
    if (broken || !isTable(node)) return !broken;
    const start = transaction.mapping.mapResult(at, 1);
    const end = transaction.mapping.mapResult(at + node.nodeSize, -1);
    if (!(start.deletedAfter && end.deletedBefore)) {
      const now = transaction.doc.nodeAt(start.pos);
      if (!(now && isTable(now) && sameGrid(node, now))) {
        broken = pos > at && pos < at + node.nodeSize ? inCell : t`Can’t move part of a table`;
      }
    }
    return !broken;
  });
  if (broken) return broken;
  if (part === null) return null;

  const cellPos = transaction.mapping.map(part, -1);
  const cell = transaction.doc.nodeAt(cellPos);
  return cell && isTableCell(cell) && from >= cellPos + 1 && to <= cellPos + 1 + cell.content.size
    ? null
    : inCell;
}
