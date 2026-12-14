import { loroSyncKey, REMOTE_META } from "@meridian/loro-prosemirror";
import { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "@meridian/markup";
import { documentMarks } from "@meridian/prosemirror-schema";
import { InputRule, Mark, mergeAttributes } from "@tiptap/core";
import { joinBackward, joinForward } from "@tiptap/pm/commands";
import type { MarkSpec, Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import { type EditorState, Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { pastSlop } from "../chrome";
import {
  findInlineCommentRun,
  getInlineCommentState,
  type InlineCommentDisplayState,
  type InlineCommentPluginMeta,
  type InlineCommentRun,
  inlineCommentDisplayKey,
  requestInlineCommentReveal,
  toggleComment,
  uncommentInlineRange,
} from "./comment-conversion";

const spec = documentMarks.inline_comment as MarkSpec;

function isInlineCommentText(node: PMNode | null | undefined): boolean {
  return Boolean(node?.isText && node.marks.some((m) => m.type.name === "inline_comment"));
}

function inProse(state: EditorState): boolean {
  const { parent } = state.selection.$from;
  return parent.isTextblock && !parent.type.spec.code;
}

function activeInlineCommentRun(state: EditorState): InlineCommentRun | null {
  // In Hidden mode the caret is always in prose, never inside a hidden comment.
  if (getInlineCommentState(state).display === "hidden") return null;
  const { $from, $to, empty } = state.selection;
  const run = findInlineCommentRun(state.doc, $from.pos);
  if (!run || $to.pos > run.to) return null;
  if (!empty) {
    return $from.pos >= run.from && $to.pos <= run.to ? run : null;
  }
  if ($from.pos > run.from && $from.pos < run.to) return run;
  const activeMarks = state.storedMarks ?? $from.marks();
  return activeMarks.some((mark) => mark.type.name === "inline_comment") ? run : null;
}

/** Walks past contiguous hidden inline comments in `direction`, returning the far edge or null. */
function skipHiddenInlineRuns(doc: PMNode, $from: ResolvedPos, direction: -1 | 1): number | null {
  const blockStart = $from.start();
  const blockEnd = $from.end();
  let cursor = $from.pos;
  let skipped = false;
  while (true) {
    const probe = direction === -1 ? cursor - 1 : cursor + 1;
    if (probe < blockStart || probe > blockEnd) break;
    const run = findInlineCommentRun(doc, probe);
    if (!run || (direction === -1 ? run.to !== cursor : run.from !== cursor)) break;
    cursor = direction === -1 ? run.from : run.to;
    skipped = true;
  }
  return skipped ? cursor : null;
}

/** In Hidden mode, skip contiguous hidden inline comments and delete the adjacent visible char. */
function deleteAdjacentInHidden(state: EditorState, view: EditorView, direction: -1 | 1): boolean {
  const { $from } = state.selection;
  const cursor = skipHiddenInlineRuns(state.doc, $from, direction);
  if (cursor === null) return false;
  const blockStart = $from.start();
  const blockEnd = $from.end();

  const tr = state.tr;
  if (direction === -1 && cursor > blockStart) {
    const code = state.doc.textBetween(cursor - 1, cursor).charCodeAt(0);
    const step = code >= 0xdc00 && code <= 0xdfff && cursor - 2 >= blockStart ? 2 : 1;
    tr.delete(cursor - step, cursor);
    tr.setSelection(TextSelection.create(tr.doc, cursor - step));
  } else if (direction === 1 && cursor < blockEnd) {
    const code = state.doc.textBetween(cursor, cursor + 1).charCodeAt(0);
    const step = code >= 0xd800 && code <= 0xdbff && cursor + 2 <= blockEnd ? 2 : 1;
    tr.delete(cursor, cursor + step);
    tr.setSelection(TextSelection.create(tr.doc, cursor));
  } else {
    const parent = $from.depth >= 1 ? $from.node($from.depth - 1) : null;
    const targetIdx = parent ? $from.index($from.depth - 1) + direction : -1;
    const adjBlock =
      parent && targetIdx >= 0 && targetIdx < parent.childCount ? parent.child(targetIdx) : null;
    if (adjBlock?.type.name !== "comment_block") {
      const moved = state.apply(
        state.tr.setSelection(TextSelection.create(state.doc, cursor)).setStoredMarks([]),
      );
      const join = direction === -1 ? joinBackward : joinForward;
      if (join(moved, (joinTr) => view.dispatch(joinTr.setStoredMarks([])), view)) {
        return true;
      }
    }
    tr.setSelection(TextSelection.create(tr.doc, cursor));
  }
  tr.setStoredMarks([]);
  view.dispatch(tr);
  return true;
}

/** In Hidden mode, move the caret across contiguous hidden inline comments in `direction`. */
function movePastHiddenInline(state: EditorState, view: EditorView, direction: -1 | 1): boolean {
  const { $from } = state.selection;
  const cursor = skipHiddenInlineRuns(state.doc, $from, direction);
  if (cursor === null) return false;
  const target =
    direction === -1 ? Math.max($from.start(), cursor - 1) : Math.min($from.end(), cursor + 1);
  view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, target)).setStoredMarks([]));
  return true;
}

type StepChange = {
  docBefore: PMNode;
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  origFrom: number;
  origTo: number;
  finalFrom: number;
  finalTo: number;
};

function collectStepChanges(transactions: readonly Transaction[], docSize: number): StepChange[] {
  const changes: StepChange[] = [];
  for (let t = 0; t < transactions.length; t++) {
    const tr = transactions[t];
    if (!tr.docChanged) continue;
    for (let s = 0; s < tr.steps.length; s++) {
      const docBefore = tr.docs[s];
      tr.steps[s].getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        let origFrom = oldStart;
        let origTo = oldEnd;
        for (let s2 = s - 1; s2 >= 0; s2--) {
          const inv = tr.steps[s2].getMap().invert();
          origFrom = inv.map(origFrom, -1);
          origTo = inv.map(origTo, 1);
        }
        for (let t2 = t - 1; t2 >= 0; t2--) {
          const inv = transactions[t2].mapping.invert();
          origFrom = inv.map(origFrom, -1);
          origTo = inv.map(origTo, 1);
        }
        let finalFrom = newStart;
        let finalTo = newEnd;
        for (let s2 = s + 1; s2 < tr.steps.length; s2++) {
          const map = tr.steps[s2].getMap();
          finalFrom = map.map(finalFrom, -1);
          finalTo = map.map(finalTo, 1);
        }
        for (let t2 = t + 1; t2 < transactions.length; t2++) {
          finalFrom = transactions[t2].mapping.map(finalFrom, -1);
          finalTo = transactions[t2].mapping.map(finalTo, 1);
        }
        changes.push({
          docBefore,
          oldStart,
          oldEnd,
          newStart,
          newEnd,
          origFrom,
          origTo,
          finalFrom: Math.max(0, Math.min(docSize, finalFrom)),
          finalTo: Math.max(0, Math.min(docSize, finalTo)),
        });
      });
    }
  }
  return changes;
}

type HiddenCommentItem = {
  kind: "inline" | "block";
  key: string;
  from: number;
  node: PMNode;
};

function hiddenCommentsInRange(doc: PMNode, from: number, to: number): HiddenCommentItem[] {
  const items: HiddenCommentItem[] = [];
  const clampedFrom = Math.max(0, Math.min(doc.content.size, from));
  const clampedTo = Math.max(clampedFrom, Math.min(doc.content.size, to));
  if (clampedFrom >= clampedTo) return items;

  doc.nodesBetween(clampedFrom, clampedTo, (node, pos) => {
    if (node.type.name === "comment_block") {
      items.push({
        kind: "block",
        key: `block:${String(node.attrs.syntax ?? "html")}:${node.textContent}`,
        from: pos,
        node,
      });
      return false;
    }
    if (node.isText && clampedFrom < pos + node.nodeSize && clampedTo > pos) {
      const mark = node.marks.find((m) => m.type.name === "inline_comment");
      if (!mark) return false;
      const text = node.text ?? "";
      if (text.length > 0) {
        items.push({
          kind: "inline",
          key: `inline:${String(mark.attrs.syntax ?? "html")}:${text}`,
          from: pos,
          node,
        });
      }
      return false;
    }
    return true;
  });
  return items;
}

type SweptHidden = { kind: "inline" | "block"; pos: number; node: PMNode };

/** Collect only hidden comments that were in `oldDoc` and are actually missing from `newDoc`. */
function collectSweptHiddenComments(
  oldDoc: PMNode,
  newDoc: PMNode,
  transactions: readonly Transaction[],
  stepChanges: readonly StepChange[],
): SweptHidden[] {
  let minOld = Number.POSITIVE_INFINITY;
  let maxOld = -1;
  let minNew = Number.POSITIVE_INFINITY;
  let maxNew = -1;

  for (const ch of stepChanges) {
    if (ch.finalFrom < minNew) minNew = ch.finalFrom;
    if (ch.finalTo > maxNew) maxNew = ch.finalTo;
    if (ch.oldEnd <= ch.oldStart) continue;
    if (ch.origFrom < minOld) minOld = ch.origFrom;
    if (ch.origTo > maxOld) maxOld = ch.origTo;
  }

  if (maxOld <= minOld) return [];
  const oldItems = hiddenCommentsInRange(oldDoc, minOld, maxOld);
  if (oldItems.length === 0) return [];

  const remainingInNew = new Map<string, number>();
  for (const item of hiddenCommentsInRange(newDoc, minNew, maxNew)) {
    remainingInNew.set(item.key, (remainingInNew.get(item.key) ?? 0) + 1);
  }

  const swept: SweptHidden[] = [];
  for (const item of oldItems) {
    const count = remainingInNew.get(item.key) ?? 0;
    if (count > 0) {
      remainingInNew.set(item.key, count - 1);
      continue;
    }
    let mappedPos = item.from;
    for (const tr of transactions) {
      mappedPos = tr.mapping.map(mappedPos, -1);
    }
    swept.push({
      kind: item.kind,
      pos: Math.max(0, Math.min(newDoc.content.size, mappedPos)),
      node: item.node,
    });
  }
  return swept;
}

/** True when `[from, to]` is a single-textblock range made entirely of `inline_comment` text. */
function isEntirelyInlineCommentText(doc: PMNode, from: number, to: number): boolean {
  if (from >= to) return false;
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return false;
  let allMarked = true;
  doc.nodesBetween(from, to, (node) => {
    if (!allMarked) return false;
    if (node.isText) {
      if (!isInlineCommentText(node)) allMarked = false;
      return false;
    }
    if (node.isInline) {
      allMarked = false;
      return false;
    }
    return true;
  });
  return allMarked;
}

export const InlineComment = Mark.create({
  name: "inline_comment",
  // Run ahead of MarkdownAutoformatExtension (200) and TipTap's default Keymap (100).
  priority: 250,
  excludes: spec.excludes,
  inclusive: spec.inclusive ?? true,
  code: spec.code,

  addStorage(): { onReveal: (() => void) | null } {
    return { onReveal: null };
  },

  addAttributes() {
    return {
      syntax: {
        default: "html",
        parseHTML: (element: HTMLElement) => element.getAttribute("data-comment-syntax") ?? "html",
        renderHTML: (attributes: Record<string, unknown>) => ({
          "data-comment-syntax": String(attributes.syntax ?? "html"),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: "span[data-inline-comment]" }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-inline-comment": "" }), 0];
  },

  addKeyboardShortcuts() {
    const isHidden = () => getInlineCommentState(this.editor.state).display === "hidden";

    const exitAndCollapse = () => {
      const { state, view } = this.editor;
      const run = activeInlineCommentRun(state);
      if (!run) return false;
      view.dispatch(
        state.tr
          .setSelection(TextSelection.create(state.doc, run.to))
          .setStoredMarks([])
          .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
      );
      return true;
    };

    return {
      "Mod-/": () => toggleComment(this.editor),

      Backspace: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;
        if (isHidden()) {
          return deleteAdjacentInHidden(state, view, -1);
        }

        const run = activeInlineCommentRun(state);
        if (!run) return false;
        if (run.text === EMPTY_INLINE_COMMENT_PLACEHOLDER) {
          view.dispatch(
            state.tr
              .delete(run.from, run.to)
              .setStoredMarks([])
              .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
          );
          return true;
        }
        // Offset 0 of a non-empty inline comment uncomments it back into formatted prose.
        if ($from.pos === run.from) {
          return uncommentInlineRange(this.editor, run.from, run.to);
        }
        return false;
      },

      Delete: () => {
        const { state, view } = this.editor;
        if (!state.selection.empty) return false;
        if (isHidden()) return deleteAdjacentInHidden(state, view, 1);
        const run = activeInlineCommentRun(state);
        if (!run) return false;
        if (run.text === EMPTY_INLINE_COMMENT_PLACEHOLDER) {
          view.dispatch(
            state.tr
              .delete(run.from, run.to)
              .setStoredMarks([])
              .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
          );
          return true;
        }
        // End of a non-empty inline comment (right before `-->` / `%%`) uncomments it back into prose.
        if (state.selection.$from.pos === run.to) {
          return uncommentInlineRange(this.editor, run.from, run.to);
        }
        return false;
      },

      ArrowLeft: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;
        if (isHidden()) {
          return $from.parentOffset === 0 ? false : movePastHiddenInline(state, view, -1);
        }
        const run = activeInlineCommentRun(state);
        if (!run) return false;
        // Stop at offset 0 inside the comment so Backspace can uncomment; a second ArrowLeft exits.
        if ($from.pos === run.from + 1 && run.text !== EMPTY_INLINE_COMMENT_PLACEHOLDER) {
          view.dispatch(
            state.tr
              .setSelection(TextSelection.create(state.doc, run.from))
              .setStoredMarks([run.mark])
              .setMeta(inlineCommentDisplayKey, { expand: run.from }),
          );
          return true;
        }
        if ($from.pos === run.from) {
          view.dispatch(
            state.tr.setSelection(TextSelection.create(state.doc, run.from)).setStoredMarks([]),
          );
          return true;
        }
        return false;
      },

      ArrowRight: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;
        if (isHidden()) {
          return $from.parentOffset >= $from.parent.content.size
            ? false
            : movePastHiddenInline(state, view, 1);
        }
        const run = activeInlineCommentRun(state);
        if (!run || $from.pos !== run.to) return false;
        // Exit the inclusive inline_comment mark so prose can be typed immediately after it.
        view.dispatch(
          state.tr
            .setSelection(TextSelection.create(state.doc, run.to))
            .setStoredMarks([])
            .setMeta(inlineCommentDisplayKey, { collapse: run.from }),
        );
        return true;
      },

      Enter: exitAndCollapse,
      Escape: exitAndCollapse,
    };
  },

  addProseMirrorPlugins() {
    let downPoint: { x: number; y: number } | null = null;

    return [
      new Plugin<InlineCommentDisplayState>({
        key: inlineCommentDisplayKey,
        state: {
          init: () => ({ display: "collapsed", expanded: new Set<number>() }),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(inlineCommentDisplayKey) as InlineCommentPluginMeta | undefined;
            const display = meta && "display" in meta ? meta.display : prev.display;

            if (
              meta &&
              "display" in meta &&
              (meta.display === "collapsed" || meta.display === "hidden")
            ) {
              return { display, expanded: new Set<number>() };
            }

            const keepRange = meta && "keepInlineIn" in meta ? meta.keepInlineIn : undefined;
            const next = new Set<number>();
            for (const pos of prev.expanded) {
              const mapped = tr.mapping.map(pos);
              if (newState.doc.nodeAt(mapped)?.type.name === "comment_block") {
                next.add(mapped);
              } else {
                const run = findInlineCommentRun(newState.doc, mapped);
                if (run && (!keepRange || (run.from >= keepRange.from && run.to <= keepRange.to))) {
                  next.add(run.from);
                }
              }
            }

            // Moving the caret into a comment_block expands it (except when hidden).
            if (display !== "hidden") {
              const { $from } = newState.selection;
              if ($from.parent.type.name === "comment_block") {
                next.add($from.before());
              }
            }

            if (meta && "expand" in meta) {
              if (newState.doc.nodeAt(meta.expand)?.type.name === "comment_block") {
                next.add(meta.expand);
              } else {
                const run = findInlineCommentRun(newState.doc, meta.expand);
                if (run) next.add(run.from);
              }
            }
            if (meta && "collapse" in meta) {
              next.delete(meta.collapse);
            }
            return { display, expanded: next };
          },
        },
        appendTransaction: (transactions, oldState, newState) => {
          const localDocTrs = transactions.filter(
            (tr) => tr.docChanged && tr.getMeta(loroSyncKey) !== REMOTE_META,
          );
          const isHidden = getInlineCommentState(newState).display === "hidden";
          const stepChanges =
            localDocTrs.length > 0
              ? collectStepChanges(localDocTrs, newState.doc.content.size)
              : [];
          let tr: Transaction | null = null;
          const ensureTr = () => {
            if (!tr) tr = newState.tr;
            return tr;
          };

          // 1. In Hidden mode:
          //    (a) single-textblock inserts inheriting the inclusive mark from a preceding hidden
          //        comment are unmarked (while moved/duplicated blocks & HTML slices keep notes);
          //    (b) two separate hidden inline comments never merge when prose between them is deleted;
          //    (c) any hidden comments swept away by a local edit are restored in document order.
          if (
            stepChanges.length > 0 &&
            getInlineCommentState(oldState).display === "hidden" &&
            !transactions.some((t) => Boolean(t.getMeta(inlineCommentDisplayKey)))
          ) {
            const commentMarkType = newState.schema.marks.inline_comment;
            if (commentMarkType) {
              for (const ch of stepChanges) {
                if (ch.finalFrom >= ch.finalTo) continue;
                const $before = ch.docBefore.resolve(ch.oldStart);
                const $after = ch.docBefore.resolve(ch.oldEnd);
                if (
                  (isInlineCommentText($before.nodeBefore) ||
                    isInlineCommentText($after.nodeAfter)) &&
                  isEntirelyInlineCommentText(newState.doc, ch.finalFrom, ch.finalTo)
                ) {
                  const out = ensureTr();
                  out.removeMark(
                    out.mapping.map(ch.finalFrom, -1),
                    out.mapping.map(ch.finalTo, 1),
                    commentMarkType,
                  );
                }
              }
            }

            // Separate two previously distinct inline comments if deleting prose between them
            // caused them to touch and merge in newState.doc.
            for (const ch of stepChanges) {
              if (ch.oldEnd <= ch.oldStart || ch.newStart !== ch.newEnd) continue;
              const $before = ch.docBefore.resolve(ch.oldStart);
              const $after = ch.docBefore.resolve(ch.oldEnd);
              if (
                !isInlineCommentText($before.nodeBefore) ||
                !isInlineCommentText($after.nodeAfter)
              ) {
                continue;
              }
              const out = ensureTr();
              const pos = Math.max(
                0,
                Math.min(out.doc.content.size, out.mapping.map(ch.finalFrom)),
              );
              out.insert(pos, out.doc.type.schema.text(" "));
            }

            const docAfterUnmark: PMNode = (tr as Transaction | null)?.doc ?? newState.doc;
            const swept = collectSweptHiddenComments(
              oldState.doc,
              docAfterUnmark,
              localDocTrs,
              stepChanges,
            );
            if (swept.length > 0) {
              const out = ensureTr();
              const savedSelection = newState.selection;
              // Insert in reverse document order so multiple items at the same point keep order.
              for (let i = swept.length - 1; i >= 0; i--) {
                const item = swept[i];
                const mapped = Math.max(
                  0,
                  Math.min(out.doc.content.size, out.mapping.map(item.pos, -1)),
                );
                const $pos = out.doc.resolve(mapped);
                if (item.kind === "inline") {
                  let targetPos: number | null = null;
                  if ($pos.parent.isTextblock && !$pos.parent.type.spec.code) {
                    targetPos = mapped;
                  } else {
                    const near = TextSelection.near($pos);
                    if (near.$from.parent.isTextblock && !near.$from.parent.type.spec.code) {
                      targetPos = near.$from.pos;
                    }
                  }
                  if (targetPos !== null) {
                    const $target = out.doc.resolve(targetPos);
                    const nodes: PMNode[] = [];
                    if (isInlineCommentText($target.nodeBefore)) {
                      nodes.push(out.doc.type.schema.text(" "));
                    }
                    nodes.push(item.node);
                    if (isInlineCommentText($target.nodeAfter)) {
                      nodes.push(out.doc.type.schema.text(" "));
                    }
                    out.insert(targetPos, nodes);
                  } else {
                    const para = out.doc.type.schema.nodes.paragraph?.create(null, item.node);
                    if (para) {
                      const blockInsert = $pos.depth >= 1 ? $pos.after(1) : mapped;
                      out.insert(blockInsert, para);
                    }
                  }
                } else {
                  const blockInsert = $pos.depth >= 1 ? $pos.after(1) : mapped;
                  out.insert(blockInsert, item.node);
                }
              }
              const headPos = Math.max(
                0,
                Math.min(out.doc.content.size, out.mapping.map(savedSelection.head, 1)),
              );
              out.setSelection(TextSelection.near(out.doc.resolve(headPos))).setStoredMarks([]);
            }
          }

          // 2. Once the writer types real text into an empty inline comment, drop the placeholder ZWS.
          if (stepChanges.length > 0) {
            const currentTr = tr as Transaction | null;
            const doc: PMNode = currentTr ? currentTr.doc : newState.doc;
            const deletionOffsets = new Set<number>();
            for (const ch of stepChanges) {
              const mappedFrom = currentTr ? currentTr.mapping.map(ch.finalFrom, -1) : ch.finalFrom;
              const mappedTo = currentTr ? currentTr.mapping.map(ch.finalTo, 1) : ch.finalTo;
              const clampedFrom = Math.max(0, Math.min(doc.content.size, mappedFrom));
              const clampedTo = Math.max(clampedFrom, Math.min(doc.content.size, mappedTo));
              doc.nodesBetween(clampedFrom, clampedTo, (node, pos) => {
                if (!node.isText || !node.text?.includes(EMPTY_INLINE_COMMENT_PLACEHOLDER)) {
                  return true;
                }
                if (!isInlineCommentText(node)) return false;
                if (node.text.length <= 1) return false;
                for (let i = 0; i < node.text.length; i++) {
                  if (node.text[i] === EMPTY_INLINE_COMMENT_PLACEHOLDER) {
                    deletionOffsets.add(pos + i);
                  }
                }
                return false;
              });
            }
            if (deletionOffsets.size > 0) {
              const out = ensureTr();
              const sorted = [...deletionOffsets].sort((a, b) => b - a);
              for (const offset of sorted) {
                out.delete(offset, offset + 1);
              }
            }
          }

          // 3. In Hidden mode, clear inline_comment from storedMarks so typing at a hidden
          // comment's edge always lands in prose instead of extending the inclusive mark.
          if (isHidden) {
            const currentTr = tr as Transaction | null;
            const sel = currentTr ? currentTr.selection : newState.selection;
            if (sel.empty) {
              const activeMarks =
                (currentTr ? currentTr.storedMarks : newState.storedMarks) ?? sel.$from.marks();
              if (activeMarks.some((m) => m.type.name === "inline_comment")) {
                ensureTr().setStoredMarks(
                  activeMarks.filter((m) => m.type.name !== "inline_comment"),
                );
              }
            }
          }

          return tr;
        },
        props: {
          // Clicking a pill (including its ::before delimiter) expands it; a plain click into a
          // different paragraph collapses expanded inline pills while leaving drags and blocks intact.
          handleDOMEvents: {
            // If Chromium retained a stale DOM anchor inside a now-hidden comment span while a
            // popover held focus, resync the DOM selection to ProseMirror's visible prose pos.
            focus: (view) => {
              if (getInlineCommentState(view.state).display !== "hidden") return false;
              const domSel = view.dom.ownerDocument.getSelection();
              const anchor = domSel?.anchorNode;
              const el = anchor instanceof Element ? anchor : (anchor?.parentElement ?? null);
              if (el?.closest("[data-inline-comment], [data-comment-block]")) {
                const { selection, doc } = view.state;
                const pos = Math.max(0, Math.min(doc.content.size, selection.from));
                domSel?.removeAllRanges();
                view.dispatch(
                  view.state.tr
                    .setSelection(TextSelection.near(doc.resolve(pos)))
                    .setStoredMarks([]),
                );
              }
              return false;
            },
            beforeinput: (view, event) => {
              if (getInlineCommentState(view.state).display !== "hidden") return false;
              const { from, to } = view.state.selection;
              if (from >= to) return false;
              if (event.inputType === "insertText" && typeof event.data === "string") {
                // Replace the selection in ProseMirror directly so Chromium's contentEditable
                // never drops unrelated display:none inline comments when merging paragraphs.
                event.preventDefault();
                const tr = view.state.tr.insertText(event.data, from, to);
                tr.removeMark(
                  from,
                  from + event.data.length,
                  view.state.schema.marks.inline_comment,
                );
                view.dispatch(tr);
                return true;
              }
              return false;
            },
            mousedown: (_view, event) => {
              downPoint = { x: event.clientX, y: event.clientY };
              return false;
            },
            mouseup: (view, event) => {
              const start = downPoint;
              downPoint = null;
              if (!start) return false;
              if (pastSlop(event.clientX - start.x, event.clientY - start.y)) return false;
              const target = event.target instanceof HTMLElement ? event.target : null;
              const el = target?.closest("[data-inline-comment]");
              const uiState = getInlineCommentState(view.state);
              const { $from } = view.state.selection;
              const keepInlineIn = $from.parent.isTextblock
                ? { from: $from.start(), to: $from.end() }
                : { from: -1, to: -1 };
              if (!(el instanceof HTMLElement)) {
                const hasOutsideInline = [...uiState.expanded].some(
                  (pos) =>
                    view.state.doc.nodeAt(pos)?.type.name !== "comment_block" &&
                    (pos < keepInlineIn.from || pos > keepInlineIn.to),
                );
                if (hasOutsideInline) {
                  view.dispatch(view.state.tr.setMeta(inlineCommentDisplayKey, { keepInlineIn }));
                }
                return false;
              }
              const { doc } = view.state;
              const domPos = view.posAtDOM(el, 0);
              const run = findInlineCommentRun(doc, domPos);
              if (!run) return false;
              if (uiState.display === "expanded" || uiState.expanded.has(run.from)) return false;
              const $run = doc.resolve(run.from);
              const runBlock = { from: $run.start(), to: $run.end() };
              const caretPos =
                view.state.selection.from > run.from && view.state.selection.from <= run.to
                  ? view.state.selection.from
                  : run.from;
              view.dispatch(
                view.state.tr
                  .setSelection(TextSelection.create(doc, caretPos))
                  .setStoredMarks([run.mark])
                  .setMeta(inlineCommentDisplayKey, { keepInlineIn: runBlock, expand: run.from }),
              );
              return true;
            },
          },
          // Typing the closing delimiter (`-->` or `%%`) inside an active inline comment closes it.
          handleTextInput: (view, from, to, text) => {
            const { state } = view;
            const run = activeInlineCommentRun(state);
            if (!run || from < run.from || to > run.to) return false;
            const closeDelim = run.mark.attrs.syntax === "obsidian" ? "%%" : "-->";
            const beforeCaret = state.doc.textBetween(run.from, from, "");
            const combined = beforeCaret + text;
            if (!combined.endsWith(closeDelim)) return false;
            const stripLen = closeDelim.length - text.length;
            let deleteFrom = from - stripLen;
            // Also trim a single space immediately before the closing delimiter.
            if (
              deleteFrom > run.from &&
              state.doc.textBetween(deleteFrom - 1, deleteFrom) === " "
            ) {
              deleteFrom -= 1;
            }
            const tr = state.tr;
            if (deleteFrom < to) tr.delete(deleteFrom, to);
            const nextRun = findInlineCommentRun(tr.doc, Math.min(run.from, tr.doc.content.size));
            const exitPos = nextRun ? nextRun.to : Math.min(deleteFrom, tr.doc.content.size);
            tr.setSelection(TextSelection.create(tr.doc, exitPos))
              .setStoredMarks([])
              .setMeta(inlineCommentDisplayKey, { collapse: run.from });
            view.dispatch(tr);
            return true;
          },
          decorations: (state) => {
            const { display, expanded } = getInlineCommentState(state);
            if (display === "expanded" || display === "hidden") return DecorationSet.empty;
            const active = activeInlineCommentRun(state);
            const positions = new Set<number>(expanded);
            if (active) positions.add(active.from);
            if (positions.size === 0) return DecorationSet.empty;
            const decorations: Decoration[] = [];
            for (const startPos of positions) {
              const run = findInlineCommentRun(state.doc, startPos);
              if (run) {
                decorations.push(
                  Decoration.inline(run.from, run.to, {
                    "data-inline-comment-active": "",
                  }),
                );
              }
            }
            return DecorationSet.create(state.doc, decorations);
          },
        },
      }),
    ];
  },

  addInputRules() {
    const editor = this.editor;
    const markType = this.type;
    return (["html", "obsidian"] as const).flatMap((syntax) => {
      const [open, close] = syntax === "html" ? ["<!--", "-->"] : ["%%", "%%"];
      return [
        // A whole comment typed out: `<!-- text -->`.
        new InputRule({
          find: new RegExp(`${open}([\\s\\S]+?)${close}$`),
          handler: ({ state, range, match }) => {
            if (!inProse(state)) return null;
            const text = (match[1] ?? "").trim();
            const mark = markType.create({ syntax });
            const value = text.length > 0 ? text : EMPTY_INLINE_COMMENT_PLACEHOLDER;
            state.tr.replaceWith(range.from, range.to, state.schema.text(value, [mark]));
            state.tr.setStoredMarks([]);
            state.tr.setMeta(inlineCommentDisplayKey, { collapse: range.from });
            requestInlineCommentReveal(editor);
          },
        }),
        // An opener mid-paragraph opens an empty comment to type in. At the start of a
        // paragraph, CommentBlock's rule comments the paragraph out instead.
        new InputRule({
          find: new RegExp(`${open}\\s$`),
          handler: ({ state, range }) => {
            if (!inProse(state) || range.from === state.selection.$from.start()) return null;
            const mark = markType.create({ syntax });
            state.tr.replaceWith(
              range.from,
              range.to,
              state.schema.text(EMPTY_INLINE_COMMENT_PLACEHOLDER, [mark]),
            );
            state.tr.setSelection(TextSelection.create(state.tr.doc, range.from + 1));
            state.tr.setStoredMarks([mark]);
            state.tr.setMeta(inlineCommentDisplayKey, { expand: range.from });
            requestInlineCommentReveal(editor);
          },
        }),
      ];
    });
  },
});
