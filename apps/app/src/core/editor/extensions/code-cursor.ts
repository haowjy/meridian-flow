import { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "@meridian/markup";
import type { KeyboardShortcutCommand } from "@tiptap/core";
import type { Mark as PMMark, Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { insertBesideFence } from "../objects";
import { getInlineCommentState } from "./comment-conversion";

const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Length in UTF-16 code units of the first (`1`) or last (`-1`) grapheme cluster in `text`. */
export function graphemeStep(text: string, direction: -1 | 1): number {
  if (!text) return 0;
  let last = 0;
  for (const seg of graphemeSegmenter.segment(text)) {
    if (direction === 1) return seg.segment.length;
    last = seg.segment.length;
  }
  return last;
}

export type MarkRun = {
  from: number;
  to: number;
  text: string;
  mark: PMMark;
};

function visibleCodeMark(node: PMNode | null | undefined, hiddenComments: boolean): PMMark | null {
  if (!node?.isText) return null;
  const mark = node.marks.find((m) => m.type.spec.code) ?? null;
  if (!mark) return null;
  if (hiddenComments && mark.type.name === "inline_comment") return null;
  return mark;
}

/** Finds the contiguous run of `markName` containing `pos` (inclusive of both boundaries). */
export function findMarkRun(doc: PMNode, pos: number, markName: string): MarkRun | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const parentStart = $pos.start();
  let runStart = -1;
  let runEnd = -1;
  let runText = "";
  let runMark: PMMark | null = null;

  const finish = (): MarkRun | null => {
    if (runStart !== -1 && runMark && pos >= runStart && pos <= runEnd) {
      return { from: runStart, to: runEnd, text: runText, mark: runMark };
    }
    runStart = -1;
    runEnd = -1;
    runText = "";
    runMark = null;
    return null;
  };

  let offset = 0;
  for (let i = 0; i < $pos.parent.childCount; i++) {
    const child = $pos.parent.child(i);
    const childFrom = parentStart + offset;
    const childTo = childFrom + child.nodeSize;
    offset += child.nodeSize;
    const mark = child.isText ? (child.marks.find((m) => m.type.name === markName) ?? null) : null;
    if (mark) {
      if (runMark && !runMark.eq(mark)) {
        const hit = finish();
        if (hit) return hit;
      }
      if (runStart === -1) {
        runStart = childFrom;
        runMark = mark;
      }
      runEnd = childTo;
      runText += child.text ?? "";
    } else {
      const hit = finish();
      if (hit) return hit;
    }
  }
  return finish();
}

function runInDirection(
  doc: PMNode,
  pos: number,
  direction: -1 | 1,
  hiddenComments: boolean,
): MarkRun | null {
  const $pos = doc.resolve(pos);
  if (!$pos.parent.isTextblock) return null;
  const parent = $pos.parent;
  const parentStart = $pos.start();
  const target = direction === -1 ? $pos.nodeBefore : $pos.nodeAfter;
  const mark = visibleCodeMark(target, hiddenComments);
  if (!mark) return null;

  // Walk sibling children of the textblock to find the exact contiguous run with `mark.eq()`.
  let offset = 0;
  const children: Array<{ node: PMNode; from: number; to: number }> = [];
  for (let i = 0; i < parent.childCount; i++) {
    const node = parent.child(i);
    const from = parentStart + offset;
    const to = from + node.nodeSize;
    children.push({ node, from, to });
    offset += node.nodeSize;
  }

  const startIdx =
    direction === -1
      ? children.findIndex((c) => c.from < pos && pos <= c.to)
      : children.findIndex((c) => c.from <= pos && pos < c.to);
  if (startIdx === -1) return null;

  let first = startIdx;
  while (first > 0) {
    const prevMark = visibleCodeMark(children[first - 1].node, hiddenComments);
    if (!prevMark?.eq(mark)) break;
    first -= 1;
  }
  let last = startIdx;
  while (last + 1 < children.length) {
    const nextMark = visibleCodeMark(children[last + 1].node, hiddenComments);
    if (!nextMark?.eq(mark)) break;
    last += 1;
  }

  let text = "";
  for (let i = first; i <= last; i++) text += children[i].node.text ?? "";
  return { from: children[first].from, to: children[last].to, text, mark };
}

function isPlaceholderRun(run: MarkRun): boolean {
  return run.mark.type.name === "inline_comment" && run.text === EMPTY_INLINE_COMMENT_PLACEHOLDER;
}

/**
 * Returns the active `code: true` inline run (`code` or `inline_comment`) at the current selection,
 * matching by exact `PMMark.eq()` identity so touching marks with different attributes never collide.
 */
export function activeCodeRun(state: EditorState, hiddenComments: boolean): MarkRun | null {
  const { $from, $to, empty } = state.selection;
  if (!$from.parent.isTextblock) return null;

  if (!empty) {
    if (!$from.sameParent($to)) return null;
    const right = runInDirection(state.doc, $from.pos, 1, hiddenComments);
    return right && $from.pos >= right.from && $to.pos <= right.to ? right : null;
  }

  const left = runInDirection(state.doc, $from.pos, -1, hiddenComments);
  const right = runInDirection(state.doc, $from.pos, 1, hiddenComments);
  if (left && right && left.mark.eq(right.mark)) {
    return left;
  }

  const activeMarks = state.storedMarks ?? $from.marks();
  const activeMark =
    activeMarks.find(
      (m) => m.type.spec.code && !(hiddenComments && m.type.name === "inline_comment"),
    ) ?? null;
  if (!activeMark) return null;
  if (right?.mark.eq(activeMark)) return right;
  if (left?.mark.eq(activeMark)) return left;
  return null;
}

export type InlineCodeArrowOptions = {
  hiddenComments: boolean;
  onExitComment?: (tr: Transaction, run: MarkRun) => void;
};

/**
 * Single unified two-step boundary state machine for all visible `code: true` inline marks
 * (`code`, HTML `inline_comment`, Obsidian `inline_comment`).
 * At any boundary `pos`, stops are ordered `[inside leftRun] <-> [plain] <-> [inside rightRun]`,
 * making `ArrowLeft` the exact inverse of `ArrowRight`.
 */
export function inlineCodeCursorArrow(
  state: EditorState,
  view: EditorView,
  direction: -1 | 1,
  opts: InlineCodeArrowOptions,
): boolean {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock) return false;

  const pos = $from.pos;
  const left = runInDirection(state.doc, pos, -1, opts.hiddenComments);
  const right = runInDirection(state.doc, pos, 1, opts.hiddenComments);
  const strictlyInside = Boolean(left && right && left.mark.eq(right.mark));
  const active = activeCodeRun(state, opts.hiddenComments);

  const dispatchAt = (targetPos: number, marks: readonly PMMark[], exited?: MarkRun): boolean => {
    const tr = state.tr
      .setSelection(TextSelection.create(state.doc, targetPos))
      .setStoredMarks(marks);
    if (exited && exited.mark.type.name === "inline_comment") {
      opts.onExitComment?.(tr, exited);
    }
    view.dispatch(tr);
    return true;
  };

  if (direction === 1) {
    if (strictlyInside && right) {
      const afterText = state.doc.textBetween(pos, right.to, "");
      const step = graphemeStep(afterText, 1);
      if (step > 0 && pos + step === right.to) {
        return dispatchAt(right.to, [right.mark]);
      }
      return false;
    }

    if (active && active.to === pos) {
      return dispatchAt(pos, [], active);
    }
    if (!active && right) {
      if (isPlaceholderRun(right)) {
        return dispatchAt(right.to, [right.mark]);
      }
      return dispatchAt(pos, [right.mark]);
    }
    if (active && active.from === pos) {
      const step = graphemeStep(active.text, 1);
      if (step > 0) {
        return dispatchAt(pos + step, [active.mark]);
      }
    }
    return false;
  }

  // direction === -1
  if (strictlyInside && left) {
    const beforeText = state.doc.textBetween(left.from, pos, "");
    const step = graphemeStep(beforeText, -1);
    if (step > 0 && pos - step === left.from) {
      return dispatchAt(left.from, [left.mark]);
    }
    return false;
  }

  if (active && active.from === pos) {
    return dispatchAt(pos, [], active);
  }
  if (!active && left) {
    return dispatchAt(pos, [left.mark]);
  }
  if (active && active.to === pos) {
    if (isPlaceholderRun(active)) {
      return dispatchAt(active.from, [], active);
    }
    const step = graphemeStep(active.text, -1);
    if (step > 0) {
      return dispatchAt(pos - step, [active.mark]);
    }
  }
  if (!active && pos > $from.start() && !left) {
    const nodeBefore = $from.nodeBefore;
    if (nodeBefore?.isText && nodeBefore.text) {
      const step = graphemeStep(nodeBefore.text, -1);
      if (step > 0 && runInDirection(state.doc, pos - step, -1, opts.hiddenComments)) {
        return dispatchAt(pos - step, []);
      }
    }
  }
  return false;
}

/**
 * Single unified decoration pass for `code` active ring and boundary carets:
 * - Emits `data-caret-start` on the active run's inline decoration (drawn via `::before`, never
 *   splitting a pill or inserting a widget inside a mark).
 * - Emits at most ONE `.meridian-boundary-caret` widget (`marks: []`) when outside a mark where
 *   ProseMirror's native `domAtPos` would draw inside the mark.
 */
export function inlineCodeCursorDecorations(
  state: EditorState,
  hiddenComments: boolean,
): DecorationSet {
  const { $from, empty } = state.selection;
  const decorations: Decoration[] = [];
  const active = activeCodeRun(state, hiddenComments);

  if (active && active.mark.type.name === "code") {
    const attrs: Record<string, string> = { "data-inline-code-active": "" };
    if (empty && $from.pos === active.from && $from.parentOffset > 0) {
      attrs["data-caret-start"] = "";
    }
    decorations.push(Decoration.inline(active.from, active.to, attrs));
  } else if (
    active &&
    active.mark.type.name === "inline_comment" &&
    empty &&
    $from.pos === active.from &&
    $from.parentOffset > 0
  ) {
    decorations.push(Decoration.inline(active.from, active.to, { "data-caret-start": "" }));
  }

  if (empty && $from.parent.isTextblock && !active) {
    const left = runInDirection(state.doc, $from.pos, -1, hiddenComments);
    const right = runInDirection(state.doc, $from.pos, 1, hiddenComments);
    let side: -1 | 1 | null = null;
    if (left) {
      side = 1;
    } else if (right && $from.parentOffset === 0) {
      side = -1;
    }
    if (side !== null) {
      decorations.push(
        Decoration.widget(
          $from.pos,
          () => {
            const el = document.createElement("span");
            el.className = "meridian-boundary-caret";
            el.setAttribute("aria-hidden", "true");
            return el;
          },
          { side, marks: [], key: `boundary-caret-${side}` },
        ),
      );
    }
  }

  return decorations.length > 0
    ? DecorationSet.create(state.doc, decorations)
    : DecorationSet.empty;
}

// ─── Visible block-stop resolver & fenced-block keymap ──────────────

export type AdjacentBlock = {
  node: PMNode;
  pos: number;
  index: number;
  skippedHidden: boolean;
};

function isHiddenBlock(node: PMNode, hiddenComments: boolean): boolean {
  return hiddenComments && node.type.name === "comment_block";
}

/** Finds the nearest visible sibling block in `direction`, skipping any hidden `comment_block`s. */
export function findAdjacentVisibleBlock(
  $from: ResolvedPos,
  direction: -1 | 1,
  hiddenComments: boolean,
): AdjacentBlock | null {
  if ($from.depth < 1) return null;
  const parent = $from.node($from.depth - 1);
  const startIndex = $from.index($from.depth - 1);
  let pos = direction === -1 ? $from.before() : $from.after();
  let idx = startIndex + direction;
  let skippedHidden = false;

  while (idx >= 0 && idx < parent.childCount) {
    const node = parent.child(idx);
    const nodePos = direction === -1 ? pos - node.nodeSize : pos;
    if (!isHiddenBlock(node, hiddenComments)) {
      return { node, pos: nodePos, index: idx, skippedHidden };
    }
    skippedHidden = true;
    pos = direction === -1 ? nodePos : pos + node.nodeSize;
    idx += direction;
  }
  return null;
}

function selectBlockTarget(tr: Transaction, target: AdjacentBlock, direction: -1 | 1): void {
  if (target.node.isTextblock) {
    const pos = direction === -1 ? target.pos + 1 + target.node.content.size : target.pos + 1;
    tr.setSelection(TextSelection.create(tr.doc, pos));
    return;
  }
  if (target.node.isAtom && target.node.type.spec.selectable !== false) {
    tr.setSelection(NodeSelection.create(tr.doc, target.pos));
    return;
  }
  const edge = direction === -1 ? target.pos + target.node.nodeSize : target.pos;
  tr.setSelection(Selection.near(tr.doc.resolve(edge), direction));
}

export type BlockBoundaryOptions = {
  fromFenced: boolean;
  onExit?: (tr: Transaction, blockPos: number) => void;
};

/**
 * Unified block-edge transition for ArrowUp/ArrowDown/ArrowLeft/ArrowRight across fenced blocks,
 * folded comment blocks, and hidden comment blocks. Guarantees no transition ever lands inside
 * a hidden comment or stalls on a React NodeView's non-editable chrome.
 */
export function stepAcrossBlockBoundary(
  view: EditorView,
  direction: -1 | 1,
  isVertical: boolean,
  opts: BlockBoundaryOptions,
): boolean {
  const { state } = view;
  const { empty, $from } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.depth < 1) return false;

  const atEdge =
    direction === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size;

  if (!isVertical && !atEdge) return false;

  if (isVertical && !atEdge) {
    const hasNewline =
      direction === -1
        ? $from.parent.textBetween(0, $from.parentOffset).includes("\n")
        : $from.parent.textBetween($from.parentOffset, $from.parent.content.size).includes("\n");
    if (hasNewline) return false;
    if (!view.endOfTextblock(direction === -1 ? "up" : "down")) return false;
  }

  const hiddenComments = getInlineCommentState(state).display === "hidden";
  const target = findAdjacentVisibleBlock($from, direction, hiddenComments);
  const blockPos = $from.before();
  const leavingComment = $from.parent.type.name === "comment_block";

  if (!target) {
    if (isVertical && opts.fromFenced) {
      const tr = state.tr;
      if (!insertBesideFence(tr, direction === -1 ? "before" : "after")) return false;
      opts.onExit?.(tr, tr.mapping.map(blockPos));
      view.dispatch(tr);
      return true;
    }
    // If hidden comment blocks sit between us and the doc edge, consume the key so we don't enter them.
    if (hiddenComments) {
      const parent = $from.node($from.depth - 1);
      const nextIdx = $from.index($from.depth - 1) + direction;
      if (nextIdx >= 0 && nextIdx < parent.childCount) {
        return true;
      }
    }
    return false;
  }

  const enteringComment = target.node.type.name === "comment_block";
  const shouldHandle =
    leavingComment ||
    enteringComment ||
    target.skippedHidden ||
    (opts.fromFenced && isVertical && direction === 1 && atEdge);
  if (!shouldHandle) return false;

  const tr = state.tr;
  selectBlockTarget(tr, target, direction);
  opts.onExit?.(tr, blockPos);
  view.dispatch(tr);
  return true;
}

/**
 * Extends a Shift+Arrow selection across an adjacent collapsed `comment_block` (so Shift-selection
 * never stalls on a folded comment's `<button>`).
 */
export function extendSelectionIntoCommentBlock(
  view: EditorView,
  direction: -1 | 1,
  isVertical: boolean,
): boolean {
  const { state } = view;
  const { $anchor, $head } = state.selection;
  if (!$head.parent.isTextblock || $head.depth < 1) return false;
  const hiddenComments = getInlineCommentState(state).display === "hidden";
  if (hiddenComments) return false;

  const atEdge =
    direction === -1 ? $head.parentOffset === 0 : $head.parentOffset === $head.parent.content.size;
  if (!atEdge && !isVertical) return false;
  if (isVertical && !atEdge && !view.endOfTextblock(direction === -1 ? "up" : "down")) return false;

  const target = findAdjacentVisibleBlock($head, direction, false);
  if (target?.node.type.name !== "comment_block") return false;

  const targetPos = direction === -1 ? target.pos + 1 + target.node.content.size : target.pos + 1;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, $anchor.pos, targetPos)));
  return true;
}

export type FencedBlockExitOptions = {
  onExit?: (tr: Transaction, blockPos: number) => void;
};

/**
 * Shared exit & boundary navigation shortcuts for fenced `code: true` blocks (`code_block`,
 * `comment_block`): triple-Enter, Mod-Enter, ArrowUp/ArrowDown/ArrowLeft/ArrowRight.
 */
export function fencedBlockExitKeymap(
  typeName: string,
  opts: FencedBlockExitOptions = {},
): Record<
  "Enter" | "Mod-Enter" | "ArrowDown" | "ArrowUp" | "ArrowLeft" | "ArrowRight",
  KeyboardShortcutCommand
> {
  const inBlock = (state: EditorState) => state.selection.$from.parent.type.name === typeName;

  return {
    Enter: ({ editor }) => {
      const { state, view } = editor;
      const { empty, $from } = state.selection;
      if (!empty || $from.parent.type.name !== typeName) return false;
      if ($from.parentOffset !== $from.parent.content.size) return false;
      if (!$from.parent.textContent.endsWith("\n\n")) return false;
      const blockPos = $from.before();
      const tr = state.tr;
      if (!insertBesideFence(tr, "after")) return false;
      tr.delete($from.pos - 2, $from.pos);
      opts.onExit?.(tr, blockPos);
      view.dispatch(tr);
      return true;
    },
    "Mod-Enter": ({ editor }) => {
      const { state, view } = editor;
      const { $from } = state.selection;
      if ($from.parent.type.name !== typeName) return false;
      const blockPos = $from.before();
      const tr = state.tr;
      if (!insertBesideFence(tr, "after")) return false;
      opts.onExit?.(tr, blockPos);
      view.dispatch(tr);
      return true;
    },
    ArrowDown: ({ editor }) =>
      inBlock(editor.state) &&
      stepAcrossBlockBoundary(editor.view, 1, true, { fromFenced: true, onExit: opts.onExit }),
    ArrowUp: ({ editor }) =>
      inBlock(editor.state) &&
      stepAcrossBlockBoundary(editor.view, -1, true, { fromFenced: true, onExit: opts.onExit }),
    ArrowLeft: ({ editor }) =>
      inBlock(editor.state) &&
      stepAcrossBlockBoundary(editor.view, -1, false, { fromFenced: true, onExit: opts.onExit }),
    ArrowRight: ({ editor }) =>
      inBlock(editor.state) &&
      stepAcrossBlockBoundary(editor.view, 1, false, { fromFenced: true, onExit: opts.onExit }),
  };
}
