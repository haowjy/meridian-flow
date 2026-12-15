import type { KeyboardShortcutCommand } from "@tiptap/core";
import type { Mark as PMMark, Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { enterBeforeFence, exitFence } from "../objects";

export type MarkRun = {
  from: number;
  to: number;
  text: string;
  mark: PMMark;
};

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

/** Returns the mark run when the selection is actively inside it (not stepped outside at a boundary). */
export function activeMarkRun(state: EditorState, markName: string): MarkRun | null {
  const { $from, $to, empty } = state.selection;
  const run = findMarkRun(state.doc, $from.pos, markName);
  if (!run || $to.pos > run.to) return null;
  if (!empty) {
    return $from.pos >= run.from && $to.pos <= run.to ? run : null;
  }
  if ($from.pos > run.from && $from.pos < run.to) return run;
  const activeMarks = state.storedMarks ?? $from.marks();
  return activeMarks.some((mark) => mark.type.name === markName) ? run : null;
}

export type InlineMarkArrowOptions = {
  onEnter?: (tr: Transaction, run: MarkRun) => void;
  onExit?: (tr: Transaction, run: MarkRun) => void;
  isPlaceholder?: (run: MarkRun) => boolean;
};

/**
 * Two-step caret movement at both boundaries of an inclusive `code: true` mark (`code`,
 * `inline_comment`): pressing ArrowLeft/ArrowRight at a boundary steps between inside and outside
 * by toggling `storedMarks` without inserting a space or skipping offset 0.
 */
export function inlineMarkArrow(
  state: EditorState,
  view: EditorView,
  markName: string,
  direction: -1 | 1,
  opts: InlineMarkArrowOptions = {},
): boolean {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock) return false;

  const active = activeMarkRun(state, markName);
  const dispatchAt = (
    pos: number,
    marks: readonly PMMark[],
    hook?: (tr: Transaction, run: MarkRun) => void,
    run?: MarkRun,
  ): boolean => {
    const tr = state.tr.setSelection(TextSelection.create(state.doc, pos)).setStoredMarks(marks);
    if (hook && run) hook(tr, run);
    view.dispatch(tr);
    return true;
  };

  if (direction === -1) {
    if (active) {
      if ($from.pos === active.from) {
        return dispatchAt(active.from, [], opts.onExit, active);
      }
      if ($from.pos === active.from + 1 && !opts.isPlaceholder?.(active)) {
        return dispatchAt(active.from, [active.mark], opts.onEnter, active);
      }
      return false;
    }
    const atEdge = findMarkRun(state.doc, $from.pos, markName);
    if (atEdge && $from.pos === atEdge.to) {
      return dispatchAt(atEdge.to, [atEdge.mark], opts.onEnter, atEdge);
    }
    if ($from.pos > $from.start()) {
      const before = findMarkRun(state.doc, $from.pos - 1, markName);
      if (before && before.to === $from.pos - 1) {
        return dispatchAt(before.to, []);
      }
    }
    return false;
  }

  if (active) {
    if ($from.pos === active.to) {
      return dispatchAt(active.to, [], opts.onExit, active);
    }
    if ($from.pos === active.to - 1 && !opts.isPlaceholder?.(active)) {
      return dispatchAt(active.to, [active.mark], opts.onEnter, active);
    }
    return false;
  }
  const atEdge = findMarkRun(state.doc, $from.pos, markName);
  if (atEdge && $from.pos === atEdge.from) {
    return dispatchAt(atEdge.from, [atEdge.mark], opts.onEnter, atEdge);
  }
  if ($from.pos < $from.end()) {
    const after = findMarkRun(state.doc, $from.pos + 1, markName);
    if (after && after.from === $from.pos + 1) {
      return dispatchAt(after.from, []);
    }
  }
  return false;
}

export type FencedBlockExitOptions = {
  onExit?: (tr: Transaction, blockPos: number) => void;
};

/**
 * Shared exit shortcuts for fenced `code: true` blocks (`code_block`, `comment_block`):
 * triple-Enter, Mod-Enter, ArrowDown at end, and ArrowUp at the first line of a leading block.
 */
export function fencedBlockExitKeymap(
  typeName: string,
  opts: FencedBlockExitOptions = {},
): Record<"Enter" | "Mod-Enter" | "ArrowDown" | "ArrowUp", KeyboardShortcutCommand> {
  return {
    Enter: ({ editor }) => {
      const { state, view } = editor;
      const { empty, $from } = state.selection;
      if (!empty || $from.parent.type.name !== typeName) return false;
      if ($from.parentOffset !== $from.parent.content.size) return false;
      if (!$from.parent.textContent.endsWith("\n\n")) return false;
      const blockPos = $from.before();
      const tr = state.tr;
      opts.onExit?.(tr, blockPos);
      if (!exitFence(tr)) return false;
      tr.delete($from.pos - 2, $from.pos);
      view.dispatch(tr);
      return true;
    },
    "Mod-Enter": ({ editor }) => {
      const { state, view } = editor;
      const { $from } = state.selection;
      if ($from.parent.type.name !== typeName) return false;
      const blockPos = $from.before();
      const tr = state.tr;
      opts.onExit?.(tr, blockPos);
      if (!exitFence(tr)) return false;
      view.dispatch(tr);
      return true;
    },
    ArrowDown: ({ editor }) => {
      const { state, view } = editor;
      const { empty, $from } = state.selection;
      if (!empty || $from.parent.type.name !== typeName) return false;
      const atEnd = $from.parentOffset === $from.parent.content.size;
      const onLastLine =
        atEnd ||
        (!$from.parent.textBetween($from.parentOffset, $from.parent.content.size).includes("\n") &&
          view.endOfTextblock("down"));
      if (!onLastLine) return false;
      const blockPos = $from.before();
      const after = state.doc.nodeAt($from.after());
      const tr = state.tr;
      if (!after) {
        if (!exitFence(tr)) return false;
        opts.onExit?.(tr, blockPos);
      } else {
        if (!atEnd) return false;
        opts.onExit?.(tr, blockPos);
        tr.setSelection(Selection.near(tr.doc.resolve($from.after()), 1));
      }
      view.dispatch(tr);
      return true;
    },
    ArrowUp: ({ editor }) => {
      const { state, view } = editor;
      const { empty, $from } = state.selection;
      if (!empty || $from.parent.type.name !== typeName) return false;
      if ($from.before() > 0) return false;
      if (
        $from.parentOffset > 0 &&
        ($from.parent.textBetween(0, $from.parentOffset).includes("\n") ||
          !view.endOfTextblock("up"))
      ) {
        return false;
      }
      const blockPos = $from.before();
      const tr = state.tr;
      if (!enterBeforeFence(tr)) return false;
      opts.onExit?.(tr, tr.mapping.map(blockPos));
      view.dispatch(tr);
      return true;
    },
  };
}
