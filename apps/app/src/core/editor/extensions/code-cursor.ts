import { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "@meridian/markup";
import { type Editor, Extension, type KeyboardShortcutCommand } from "@tiptap/core";
import type { Mark as PMMark, Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { insertBesideFence } from "../objects";
import { isFencedBlock } from "../objects/object-types";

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

type MarkMatcher = (node: PMNode) => PMMark | null;

function visibleCodeMark(hiddenComments: boolean): MarkMatcher {
  return (node) => {
    if (!node.isText) return null;
    const mark = node.marks.find((m) => m.type.spec.code) ?? null;
    if (!mark) return null;
    if (hiddenComments && mark.type.name === "inline_comment") return null;
    return mark;
  };
}

/**
 * Finds the contiguous textblock run matching `matchMark` in `direction` (`-1` = ending at or
 * containing `$pos`, `1` = starting at or containing `$pos`) without allocating a child array.
 */
function findRunInDirection(
  $pos: ResolvedPos,
  direction: -1 | 1,
  matchMark: MarkMatcher,
): MarkRun | null {
  if (!$pos.parent.isTextblock) return null;
  const parent = $pos.parent;
  let startIdx = $pos.index();
  if ($pos.textOffset === 0 && direction === -1) {
    startIdx -= 1;
  }
  if (startIdx < 0 || startIdx >= parent.childCount) return null;

  const mark = matchMark(parent.child(startIdx));
  if (!mark) return null;

  let first = startIdx;
  while (first > 0 && matchMark(parent.child(first - 1))?.eq(mark)) {
    first -= 1;
  }
  let last = startIdx;
  while (last + 1 < parent.childCount && matchMark(parent.child(last + 1))?.eq(mark)) {
    last += 1;
  }

  let from = $pos.start();
  for (let i = 0; i < first; i++) from += parent.child(i).nodeSize;
  let to = from;
  let text = "";
  for (let i = first; i <= last; i++) {
    const child = parent.child(i);
    to += child.nodeSize;
    text += child.text ?? "";
  }
  return { from, to, text, mark };
}

/** Finds the contiguous run of `markName` containing `pos` (inclusive, left-biased at touching runs). */
export function findMarkRun(doc: PMNode, pos: number, markName: string): MarkRun | null {
  const $pos = doc.resolve(pos);
  const match: MarkMatcher = (node) =>
    node.isText ? (node.marks.find((m) => m.type.name === markName) ?? null) : null;
  return findRunInDirection($pos, -1, match) ?? findRunInDirection($pos, 1, match);
}

function isPlaceholderRun(run: MarkRun): boolean {
  return run.mark.type.name === "inline_comment" && run.text === EMPTY_INLINE_COMMENT_PLACEHOLDER;
}

function resolveActiveFromSides(
  state: EditorState,
  left: MarkRun | null,
  right: MarkRun | null,
  hiddenComments: boolean,
): MarkRun | null {
  if (left && right && left.mark.eq(right.mark)) return left;
  const activeMarks = state.storedMarks ?? state.selection.$from.marks();
  const activeMark =
    activeMarks.find(
      (m) => m.type.spec.code && !(hiddenComments && m.type.name === "inline_comment"),
    ) ?? null;
  if (!activeMark) return null;
  if (right?.mark.eq(activeMark)) return right;
  if (left?.mark.eq(activeMark)) return left;
  return null;
}

/**
 * Returns the active `code: true` inline run (`code` or `inline_comment`) at the current selection,
 * matching by exact `PMMark.eq()` identity so touching marks with different attributes never collide.
 */
export function activeCodeRun(state: EditorState, hiddenComments: boolean): MarkRun | null {
  const { $from, $to, empty } = state.selection;
  if (!$from.parent.isTextblock) return null;
  const match = visibleCodeMark(hiddenComments);

  if (!empty) {
    if (!$from.sameParent($to)) return null;
    const right = findRunInDirection($from, 1, match);
    return right && $from.pos >= right.from && $to.pos <= right.to ? right : null;
  }

  const left = findRunInDirection($from, -1, match);
  const right = findRunInDirection($from, 1, match);
  return resolveActiveFromSides(state, left, right, hiddenComments);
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
  const match = visibleCodeMark(opts.hiddenComments);
  const left = findRunInDirection($from, -1, match);
  const right = findRunInDirection($from, 1, match);
  const strictlyInside = Boolean(left && right && left.mark.eq(right.mark));
  const active = resolveActiveFromSides(state, left, right, opts.hiddenComments);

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

  const ahead = direction === 1 ? right : left;
  if (strictlyInside && ahead) {
    const edge = direction === 1 ? ahead.to : ahead.from;
    const textBetween =
      direction === 1 ? state.doc.textBetween(pos, edge, "") : state.doc.textBetween(edge, pos, "");
    const step = graphemeStep(textBetween, direction);
    if (step > 0 && pos + direction * step === edge) {
      return dispatchAt(edge, [ahead.mark]);
    }
    return false;
  }

  // Exiting active run at its far edge in `direction`.
  if (active && pos === (direction === 1 ? active.to : active.from)) {
    return dispatchAt(pos, [], active);
  }
  // Entering `ahead` run from outside.
  if (!active && ahead) {
    if (direction === 1 && isPlaceholderRun(ahead)) {
      return dispatchAt(ahead.to, [ahead.mark]);
    }
    return dispatchAt(pos, [ahead.mark]);
  }
  // Stepping inside active run from its near edge (explicit so widgets/atom chips never trap).
  if (active && pos === (direction === 1 ? active.from : active.to)) {
    if (direction === -1 && isPlaceholderRun(active)) {
      return dispatchAt(active.from, [], active);
    }
    const step = graphemeStep(active.text, direction);
    if (step > 0) {
      return dispatchAt(pos + direction * step, [active.mark]);
    }
  }
  // Moving left from plain text or an inline atom onto a mark's right edge must land outside (`storedMarks = []`).
  if (direction === -1 && !active && pos > $from.start() && !left) {
    const nodeBefore = $from.nodeBefore;
    const step =
      nodeBefore?.isText && nodeBefore.text
        ? graphemeStep(nodeBefore.text, -1)
        : (nodeBefore?.nodeSize ?? 0);
    if (step > 0 && findRunInDirection(state.doc.resolve(pos - step), -1, match)) {
      return dispatchAt(pos - step, []);
    }
  }
  return false;
}

/**
 * Single unified decoration pass for `code` active ring and boundary carets:
 * - Emits `data-caret-start` across the first child node of `active` (never splitting a word/text
 *   node, so kerning and spellcheck stay intact while multi-node runs like `` `ab**cd**` `` still
 *   draw at most one caret).
 * - Emits at most ONE `.meridian-boundary-caret` widget (`marks: []`) when outside a mark where
 *   ProseMirror's native `domAtPos` would draw inside the mark.
 */
export function inlineCodeCursorDecorations(
  state: EditorState,
  hiddenComments: boolean,
): DecorationSet {
  const { $from, empty } = state.selection;
  if (!$from.parent.isTextblock) return DecorationSet.empty;

  const match = visibleCodeMark(hiddenComments);
  const left = empty ? findRunInDirection($from, -1, match) : null;
  const right = empty ? findRunInDirection($from, 1, match) : null;
  const active = empty
    ? resolveActiveFromSides(state, left, right, hiddenComments)
    : activeCodeRun(state, hiddenComments);

  const decorations: Decoration[] = [];
  if (active) {
    if (active.mark.type.name === "code") {
      decorations.push(
        Decoration.inline(active.from, active.to, { "data-inline-code-active": "" }),
      );
    }
    if (empty && $from.pos === active.from && $from.parentOffset > 0 && active.from < active.to) {
      const firstChild = state.doc.resolve(active.from).nodeAfter;
      const caretEnd = firstChild
        ? Math.min(active.to, active.from + firstChild.nodeSize)
        : active.to;
      decorations.push(
        Decoration.inline(active.from, caretEnd, {
          "data-caret-start": "",
        }),
      );
    }
  } else if (empty) {
    const side: -1 | 1 | null = left ? 1 : right && $from.parentOffset === 0 ? -1 : null;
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

type AdjacentBlock = {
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

/**
 * Moves the selection out of `$from`'s block into the nearest visible sibling (preferring after,
 * then before), or inserts a paragraph after when leaving a lone fenced block.
 */
export function leaveBlock(
  tr: Transaction,
  $from: ResolvedPos,
  hiddenComments: boolean,
  preferBeforeFallback = false,
): boolean {
  const after = findAdjacentVisibleBlock($from, 1, hiddenComments);
  if (after) {
    selectBlockTarget(tr, after, 1);
    return true;
  }
  if (preferBeforeFallback) {
    const before = findAdjacentVisibleBlock($from, -1, hiddenComments);
    if (before) {
      selectBlockTarget(tr, before, -1);
      return true;
    }
  }
  return insertBesideFence(tr, "after");
}

function isAtBlockEdge(
  view: EditorView,
  $pos: ResolvedPos,
  direction: -1 | 1,
  isVertical: boolean,
): boolean {
  const atEdge =
    direction === -1 ? $pos.parentOffset === 0 : $pos.parentOffset === $pos.parent.content.size;
  if (!isVertical) return atEdge;
  if (atEdge) return true;
  const hasNewline =
    direction === -1
      ? $pos.parent.textBetween(0, $pos.parentOffset).includes("\n")
      : $pos.parent.textBetween($pos.parentOffset, $pos.parent.content.size).includes("\n");
  return !hasNewline && view.endOfTextblock(direction === -1 ? "up" : "down");
}

export type BlockBoundaryOptions = {
  hiddenComments: boolean;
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
  if (!isAtBlockEdge(view, $from, direction, isVertical)) return false;

  const { hiddenComments } = opts;
  const fromFenced = isFencedBlock($from.parent);
  const target = findAdjacentVisibleBlock($from, direction, hiddenComments);
  const blockPos = $from.before();
  const leavingComment = $from.parent.type.name === "comment_block";
  const atEdge =
    direction === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size;

  if (!target) {
    if (isVertical && fromFenced) {
      const tr = state.tr;
      if (!insertBesideFence(tr, direction === -1 ? "before" : "after")) return false;
      opts.onExit?.(tr, tr.mapping.map(blockPos));
      view.dispatch(tr);
      return true;
    }
    if (hiddenComments) {
      const parent = $from.node($from.depth - 1);
      const nextIdx = $from.index($from.depth - 1) + direction;
      if (nextIdx >= 0 && nextIdx < parent.childCount) return true;
    }
    return false;
  }

  const enteringComment = target.node.type.name === "comment_block";
  const shouldHandle =
    leavingComment ||
    enteringComment ||
    target.skippedHidden ||
    (fromFenced && isVertical && direction === 1 && atEdge);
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
  hiddenComments: boolean,
): boolean {
  if (hiddenComments) return false;
  const { state } = view;
  const { $anchor, $head } = state.selection;
  if (!$head.parent.isTextblock || $head.depth < 1) return false;
  if (!isAtBlockEdge(view, $head, direction, isVertical)) return false;

  const target = findAdjacentVisibleBlock($head, direction, false);
  if (target?.node.type.name !== "comment_block") return false;

  const targetPos = direction === -1 ? target.pos + 1 + target.node.content.size : target.pos + 1;
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, $anchor.pos, targetPos)));
  return true;
}

/**
 * Prevents silent cross-type merges with any fenced block (`code_block` or `comment_block`) on
 * Backspace/Delete:
 * - An empty block beside a fence is deleted cleanly.
 * - A seam-only range selection (e.g. Shift+Right across only the block seam) collapses without
 *   merging.
 * - A non-empty block at its edge steps into the fence (visible) or stops (hidden comment).
 */
function handleCrossFenceDelete(
  view: EditorView,
  direction: -1 | 1,
  hiddenComments: boolean,
): boolean {
  const { state } = view;
  const { $from, $to, empty } = state.selection;

  if (!empty) {
    if ($from.sameParent($to)) return false;
    const seamOnly =
      $from.parentOffset === $from.parent.content.size &&
      $to.parentOffset === 0 &&
      (isFencedBlock($from.parent) || isFencedBlock($to.parent));
    if (!seamOnly) return false;
    const keepPos = isFencedBlock($from.parent) ? $to.pos : $from.pos;
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, keepPos)));
    return true;
  }

  const atEdge =
    direction === -1 ? $from.parentOffset === 0 : $from.parentOffset === $from.parent.content.size;
  if (!atEdge) return false;
  const immediate = findAdjacentVisibleBlock($from, direction, false);
  if (!immediate) return false;
  if (!isFencedBlock(immediate.node) && !isFencedBlock($from.parent)) return false;
  // Same-type fenced blocks (e.g. code_block next to code_block) only guard cross-type merges.
  if (immediate.node.type === $from.parent.type) return false;

  if (!isFencedBlock($from.parent) && $from.parent.content.size === 0) {
    const blockFrom = $from.before();
    const blockTo = $from.after();
    const target = findAdjacentVisibleBlock($from, direction, hiddenComments);
    const tr = state.tr.delete(blockFrom, blockTo);
    if (target) {
      const mappedPos = tr.mapping.map(target.pos);
      const mappedNode = tr.doc.nodeAt(mappedPos);
      if (mappedNode) {
        selectBlockTarget(tr, { ...target, pos: mappedPos, node: mappedNode }, direction);
      }
    }
    view.dispatch(tr);
    return true;
  }

  if (isHiddenBlock(immediate.node, hiddenComments)) return true;
  const tr = state.tr;
  selectBlockTarget(tr, immediate, direction);
  view.dispatch(tr);
  return true;
}

export type FencedBlockKeymapOptions = {
  isHidden?: (state: EditorState) => boolean;
  /** Unwraps the fence at `blockPos` into prose/paragraph, placing caret at `caret` edge. */
  unwrap: (editor: Editor, blockPos: number, caret: "start" | "end") => boolean;
  /** Optional hook when leaving this fence (e.g. collapse `comment_block`). */
  onExit?: (tr: Transaction, blockPos: number) => void;
};

/**
 * Shared inside-fence keymap for all `code: true` blocks (`code_block`, `comment_block`):
 * triple-Enter, Mod-Enter, ArrowUp/Down/Left/Right exits, and offset-0 Backspace / end Delete unwrap.
 * Outer-boundary navigation and cross-fence delete protection live in `CodeCursorExtension`.
 */
export function fencedBlockKeymap(
  typeName: string,
  opts: FencedBlockKeymapOptions,
): Record<
  | "Enter"
  | "Mod-Enter"
  | "ArrowDown"
  | "ArrowUp"
  | "ArrowLeft"
  | "ArrowRight"
  | "Backspace"
  | "Delete",
  KeyboardShortcutCommand
> {
  const hiddenOf = (state: EditorState) => opts.isHidden?.(state) ?? false;
  const step = (state: EditorState, view: EditorView, dir: -1 | 1, vertical: boolean) => {
    if (state.selection.$from.parent.type.name !== typeName) return false;
    return stepAcrossBlockBoundary(view, dir, vertical, {
      hiddenComments: hiddenOf(state),
      onExit: opts.onExit,
    });
  };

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
    ArrowDown: ({ editor }) => step(editor.state, editor.view, 1, true),
    ArrowUp: ({ editor }) => step(editor.state, editor.view, -1, true),
    ArrowLeft: ({ editor }) => step(editor.state, editor.view, -1, false),
    ArrowRight: ({ editor }) => step(editor.state, editor.view, 1, false),
    Backspace: ({ editor }) => {
      const { $from, empty } = editor.state.selection;
      if (empty && $from.parent.type.name === typeName && $from.parentOffset === 0) {
        return opts.unwrap(editor, $from.before(), "start");
      }
      return false;
    },
    Delete: ({ editor }) => {
      const { $from, empty } = editor.state.selection;
      if (
        empty &&
        $from.parent.type.name === typeName &&
        $from.parentOffset === $from.parent.content.size
      ) {
        return opts.unwrap(editor, $from.before(), "end");
      }
      return false;
    },
  };
}

export type CodeCursorExtensionOptions = {
  isHiddenComments: (state: EditorState) => boolean;
  onExitComment?: (tr: Transaction, run: MarkRun) => void;
};

/**
 * Shared cursor & boundary owner for all `code: true` marks (`code`, `inline_comment`) and fenced
 * blocks (`code_block`, `comment_block`). Runs at priority 180 — after per-type extensions
 * (250/190) and MarkdownAutoformatExtension (200), and ahead of nesting/reference/default keymaps (100).
 */
export const CodeCursorExtension = Extension.create<CodeCursorExtensionOptions>({
  name: "codeCursor",
  priority: 180,

  addOptions() {
    return {
      isHiddenComments: () => false,
      onExitComment: undefined,
    };
  },

  addKeyboardShortcuts() {
    const isHidden = () => this.options.isHiddenComments(this.editor.state);
    const arrowHorizontal = (direction: -1 | 1) => {
      const { state, view } = this.editor;
      const hiddenComments = isHidden();
      if (
        inlineCodeCursorArrow(state, view, direction, {
          hiddenComments,
          onExitComment: this.options.onExitComment,
        })
      ) {
        return true;
      }
      return stepAcrossBlockBoundary(view, direction, false, { hiddenComments });
    };
    const arrowVertical = (direction: -1 | 1) =>
      stepAcrossBlockBoundary(this.editor.view, direction, true, { hiddenComments: isHidden() });
    const crossDelete = (direction: -1 | 1) =>
      handleCrossFenceDelete(this.editor.view, direction, isHidden());

    return {
      ArrowLeft: () => arrowHorizontal(-1),
      ArrowRight: () => arrowHorizontal(1),
      ArrowUp: () => arrowVertical(-1),
      ArrowDown: () => arrowVertical(1),
      "Shift-ArrowLeft": () =>
        extendSelectionIntoCommentBlock(this.editor.view, -1, false, isHidden()),
      "Shift-ArrowRight": () =>
        extendSelectionIntoCommentBlock(this.editor.view, 1, false, isHidden()),
      "Shift-ArrowUp": () =>
        extendSelectionIntoCommentBlock(this.editor.view, -1, true, isHidden()),
      "Shift-ArrowDown": () =>
        extendSelectionIntoCommentBlock(this.editor.view, 1, true, isHidden()),
      Backspace: () => crossDelete(-1),
      "Alt-Backspace": () => crossDelete(-1),
      "Mod-Backspace": () => crossDelete(-1),
      Delete: () => crossDelete(1),
      "Alt-Delete": () => crossDelete(1),
      "Mod-Delete": () => crossDelete(1),
    };
  },

  addProseMirrorPlugins() {
    const isHiddenComments = this.options.isHiddenComments;
    return [
      new Plugin({
        key: new PluginKey("codeCursor"),
        appendTransaction(transactions, oldState, newState) {
          if (!newState.selection.empty) return null;
          const hidden = isHiddenComments(newState);
          const { $from } = newState.selection;
          const activeMarks = newState.storedMarks ?? $from.marks();
          const codeMarks = activeMarks.filter((m) => m.type.spec.code);
          if (codeMarks.length === 0) return null;

          const docChanged = transactions.some((tr) => tr.docChanged);
          const oldRun =
            docChanged && oldState.selection.empty ? activeCodeRun(oldState, false) : null;
          const newRun = activeCodeRun(newState, hidden);

          const toDrop = codeMarks.filter((mark) => {
            if (hidden && mark.type.name === "inline_comment") return true;
            if (oldRun?.mark.type === mark.type && newRun?.mark.type !== mark.type) {
              return true;
            }
            return false;
          });
          if (toDrop.length === 0) return null;
          const dropSet = new Set(toDrop.map((m) => m.type));
          return newState.tr.setStoredMarks(activeMarks.filter((m) => !dropSet.has(m.type)));
        },
        props: {
          decorations(state) {
            return inlineCodeCursorDecorations(state, isHiddenComments(state));
          },
        },
      }),
    ];
  },
});
