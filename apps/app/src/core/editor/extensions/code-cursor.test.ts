// @vitest-environment jsdom
import { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "@meridian/markup";
import type { Editor, JSONContent } from "@tiptap/core";
import type { Mark as PMMark } from "@tiptap/pm/model";
import { EditorState, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { Decoration, EditorView } from "@tiptap/pm/view";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createStandaloneEditor, type StandaloneEditor } from "@/test-support/standalone-editor";
import {
  activeCodeRun,
  type CodeCursorExtensionOptions,
  graphemeStep,
  inlineCodeCursorArrow,
  inlineCodeCursorDecorations,
  stepAcrossBlockBoundary,
} from "./code-cursor";
import { type InlineCommentDisplay, inlineCommentDisplayKey } from "./comment-conversion";

const IS_MAC = typeof navigator !== "undefined" && /Mac|iP(hone|[oa]d)/.test(navigator.platform);
const MOD_KEY: KeyboardEventInit = IS_MAC ? { metaKey: true } : { ctrlKey: true };

// ─── Shared editor & event helpers ───────────────────────────────────────────

function setDoc(
  editor: Editor,
  content: JSONContent[],
  display: InlineCommentDisplay = "collapsed",
): void {
  const nextDoc = editor.schema.nodeFromJSON({ type: "doc", content });
  const tr = editor.state.tr
    .replaceWith(0, editor.state.doc.content.size, nextDoc.content)
    .setMeta(inlineCommentDisplayKey, { display });
  tr.setSelection(TextSelection.near(tr.doc.resolve(1))).setStoredMarks([]);
  editor.view.dispatch(tr);
}

function setCaret(editor: Editor, pos: number, marks: readonly PMMark[] | null = []): void {
  const tr = editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos));
  if (marks !== null) tr.setStoredMarks(marks);
  editor.view.dispatch(tr);
}

function pressKey(editor: Editor, key: string, init: KeyboardEventInit = {}): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  editor.view.dom.dispatchEvent(event);
  return event.defaultPrevented;
}

function typeChar(editor: Editor, character: string): void {
  const { from, to } = editor.state.selection;
  const insert = () => editor.state.tr.insertText(character, from, to);
  const handled = editor.view.someProp("handleTextInput", (fn) =>
    fn(editor.view, from, to, character, insert),
  );
  if (!handled) editor.view.dispatch(insert());
}

/**
 * The caret move a browser makes on ArrowLeft / ArrowRight when no keymap handles it: one
 * grapheme or one inline atom, clearing stored marks.
 */
function nativeHorizontalStep(state: EditorState, direction: -1 | 1): Transaction | null {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock) return null;
  const node = direction === 1 ? $from.nodeAfter : $from.nodeBefore;
  if (!node) return null;
  const step = node.isText ? graphemeStep(node.text ?? "", direction) : node.nodeSize;
  if (step <= 0) return null;
  return state.tr.setSelection(TextSelection.create(state.doc, $from.pos + step * direction));
}

/**
 * The browser/ProseMirror move into the adjacent block when no keymap handles an arrow at a
 * block edge, so a missed hidden-comment guard still lands somewhere the test can see.
 */
function nativeBlockStep(state: EditorState, direction: -1 | 1): Transaction | null {
  const { $from } = state.selection;
  if (!$from.parent.isTextblock || $from.depth < 1) return null;
  const boundary = direction === -1 ? $from.before() - 1 : $from.after() + 1;
  if (boundary < 0 || boundary > state.doc.content.size) return null;
  return state.tr.setSelection(Selection.near(state.doc.resolve(boundary), direction));
}

function dispatchNative(
  view: Pick<EditorView, "dispatch">,
  transaction: Transaction | null,
): boolean {
  if (!transaction) return false;
  view.dispatch(transaction);
  return true;
}

/** ArrowLeft / ArrowRight through the full keymap stack, then the browser's own move. */
function stepHorizontalInParagraph(editor: Editor, direction: -1 | 1): boolean {
  const key = direction === 1 ? "ArrowRight" : "ArrowLeft";
  if (pressKey(editor, key)) return true;
  return dispatchNative(editor.view, nativeHorizontalStep(editor.state, direction));
}

/**
 * An EditorView stand-in over a bare EditorState, for loops too large to run through jsdom.
 * `endOfTextblock` is always true: callers place the caret at a textblock edge.
 */
function headlessView(initial: EditorState): EditorView {
  let state = initial;
  return {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      state = state.apply(tr);
    },
    endOfTextblock: () => true,
  } as unknown as EditorView;
}

/** The options the app configures on CodeCursorExtension, read from the test editor. */
function codeCursorOptions(editor: Editor): CodeCursorExtensionOptions {
  const extension = editor.extensionManager.extensions.find((e) => e.name === "codeCursor");
  if (!extension) throw new Error("codeCursor extension missing");
  return extension.options as CodeCursorExtensionOptions;
}

/**
 * Simulates Backspace / Delete inside a textblock when keymaps return false
 * (native browser single-character deletion).
 */
function pressDeleteOrNative(
  editor: Editor,
  key: "Backspace" | "Delete",
  init: KeyboardEventInit = {},
): boolean {
  if (pressKey(editor, key, init)) return true;
  const { state } = editor;
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock) return false;
  if (key === "Backspace" && $from.parentOffset > 0) {
    editor.view.dispatch(state.tr.delete($from.pos - 1, $from.pos));
    return true;
  }
  if (key === "Delete" && $from.parentOffset < $from.parent.content.size) {
    editor.view.dispatch(state.tr.delete($from.pos, $from.pos + 1));
    return true;
  }
  return false;
}

function markIdentity(mark: PMMark | null | undefined): string {
  if (!mark) return "plain";
  if (mark.type.name === "inline_comment") {
    return `inline_comment:${String(mark.attrs.syntax ?? "html")}`;
  }
  return mark.type.name;
}

function activeMarkId(state: EditorState, hiddenComments = false): string {
  return markIdentity(activeCodeRun(state, hiddenComments)?.mark);
}

function stopSignature(state: EditorState, hiddenComments = false): string {
  return `${state.selection.from}:${activeMarkId(state, hiddenComments)}`;
}

type DecorationInternals = Decoration & {
  type?: { attrs?: Record<string, string> };
  spec?: { key?: string };
};

function countBoundaryCarets(
  state: EditorState,
  hiddenComments = false,
): {
  caretStart: number;
  boundaryWidget: number;
} {
  const decos = inlineCodeCursorDecorations(state, hiddenComments).find() as DecorationInternals[];
  let caretStart = 0;
  let boundaryWidget = 0;
  for (const dec of decos) {
    if (dec.type?.attrs && "data-caret-start" in dec.type.attrs) caretStart += 1;
    if (typeof dec.spec?.key === "string" && dec.spec.key.startsWith("boundary-caret-")) {
      boundaryWidget += 1;
    }
  }
  return { caretStart, boundaryWidget };
}

function blockPositions(
  editor: Editor,
): Array<{ index: number; pos: number; end: number; type: string }> {
  const out: Array<{ index: number; pos: number; end: number; type: string }> = [];
  let pos = 0;
  editor.state.doc.forEach((node, _offset, index) => {
    out.push({ index, pos, end: pos + node.nodeSize, type: node.type.name });
    pos += node.nodeSize;
  });
  return out;
}

// ─── 1. Inline two-step reversibility, progress, decorations, and typing ─────

type InlineSegment = { name: string; nodes: JSONContent[] };

const INLINE_SEGMENTS: readonly InlineSegment[] = [
  { name: "plain", nodes: [{ type: "text", text: "ab" }] },
  { name: "code", nodes: [{ type: "text", text: "cd", marks: [{ type: "code" }] }] },
  {
    name: "html",
    nodes: [
      { type: "text", text: "ef", marks: [{ type: "inline_comment", attrs: { syntax: "html" } }] },
    ],
  },
  {
    name: "obsidian",
    nodes: [
      {
        type: "text",
        text: "gh",
        marks: [{ type: "inline_comment", attrs: { syntax: "obsidian" } }],
      },
    ],
  },
  {
    name: "empty_comment",
    nodes: [
      {
        type: "text",
        text: EMPTY_INLINE_COMMENT_PLACEHOLDER,
        marks: [{ type: "inline_comment", attrs: { syntax: "html" } }],
      },
    ],
  },
  {
    name: "reference",
    nodes: [{ type: "reference", attrs: { href: "doc:1", label: "Note" } }],
  },
  {
    name: "code_strong",
    nodes: [
      { type: "text", text: "ij", marks: [{ type: "code" }] },
      { type: "text", text: "kl", marks: [{ type: "code" }, { type: "strong" }] },
    ],
  },
];

function buildParagraph(segments: readonly InlineSegment[]): JSONContent[] {
  return [{ type: "paragraph", content: segments.flatMap((s) => s.nodes) }];
}

function allPairs<T>(items: readonly T[]): Array<[T, T]> {
  const out: Array<[T, T]> = [];
  for (const a of items) {
    for (const b of items) out.push([a, b]);
  }
  return out;
}

function allTriples<T>(items: readonly T[]): Array<[T, T, T]> {
  const out: Array<[T, T, T]> = [];
  for (const a of items) {
    for (const b of items) {
      for (const c of items) out.push([a, b, c]);
    }
  }
  return out;
}

describe("code-cursor invariants", () => {
  let fixture: StandaloneEditor;
  let editor: Editor;

  beforeAll(() => {
    fixture = createStandaloneEditor({
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });
    editor = fixture.editor;
    // Do not focus the DOM: ProseMirror's selectionToDOM creates a live Range per dispatch,
    // which accumulates in jsdom's WeakRef range set and makes DOM updates O(N^2).
  });

  afterAll(() => {
    fixture.destroy();
  });

  describe("1. inline two-step reversibility, progress, single boundary caret, and typing parity", () => {
    // A walker that drives one textblock with ArrowLeft/ArrowRight: `step` returns false once the
    // caret cannot move further in that direction.
    type ParagraphWalker = {
      readonly state: EditorState;
      dispatch(tr: Transaction): void;
      step(direction: -1 | 1): boolean;
    };

    function editorWalker(segments: readonly InlineSegment[]): ParagraphWalker {
      setDoc(editor, buildParagraph(segments), "collapsed");
      return {
        get state() {
          return editor.state;
        },
        dispatch: (tr) => editor.view.dispatch(tr),
        step: (direction) => stepHorizontalInParagraph(editor, direction),
      };
    }

    function walk(walker: ParagraphWalker, direction: -1 | 1, label: string): string[] {
      const para = walker.state.doc.firstChild;
      if (!para) throw new Error(`[${label}] missing paragraph`);
      const startPos = 1;
      const endPos = 1 + para.content.size;
      const key = direction === 1 ? "ArrowRight" : "ArrowLeft";
      const caretPos = (): number => walker.state.selection.from;
      const { tr } = walker.state;
      walker.dispatch(
        tr
          .setSelection(TextSelection.create(tr.doc, direction === 1 ? startPos : endPos))
          .setStoredMarks([]),
      );

      const stops: string[] = [stopSignature(walker.state)];
      const seen = new Set<string>(stops);
      const maxSteps = para.content.size * 4 + 8;

      for (let step = 0; step < maxSteps; step++) {
        const carets = countBoundaryCarets(walker.state);
        expect(
          carets.caretStart + carets.boundaryWidget,
          `[${label}] ${key}: >1 boundary caret at ${stops.at(-1)}: ${JSON.stringify(carets)}`,
        ).toBeLessThanOrEqual(1);

        const prevPos = caretPos();
        const prevSig = stops[stops.length - 1];
        const moved = walker.step(direction);
        const nextSig = stopSignature(walker.state);

        if (!moved) {
          expect(caretPos(), `[${label}] ${key} stalled at ${prevSig}`).toBe(
            direction === 1 ? endPos : startPos,
          );
          expect(activeMarkId(walker.state), `[${label}] ${key} ended inside a mark`).toBe("plain");
          break;
        }

        expect(
          (caretPos() - prevPos) * direction,
          `[${label}] ${key} moved the wrong way ${prevSig} -> ${nextSig}`,
        ).toBeGreaterThanOrEqual(0);
        expect(nextSig, `[${label}] ${key} made no progress at ${prevSig}`).not.toBe(prevSig);
        expect(seen.has(nextSig), `[${label}] ${key} looped to ${nextSig}`).toBe(false);
        seen.add(nextSig);
        stops.push(nextSig);
      }

      expect(caretPos(), `[${label}] ${key} did not reach the paragraph edge`).toBe(
        direction === 1 ? endPos : startPos,
      );
      return stops;
    }

    function walkBothWays(walker: ParagraphWalker, label: string): void {
      const forward = walk(walker, 1, label);
      const backward = walk(walker, -1, label);
      expect(backward.slice().reverse(), `[${label}] reverse mismatch`).toEqual(forward);
    }

    it("all 49 inline pairs: ArrowRight and ArrowLeft are exact reverses with <=1 boundary caret", () => {
      for (const pair of allPairs(INLINE_SEGMENTS)) {
        walkBothWays(editorWalker(pair), pair.map((s) => s.name).join(" + "));
      }
    });

    it("all 343 inline triples: ArrowRight and ArrowLeft are exact reverses with <=1 boundary caret", () => {
      // The pairs above go through the EditorView and its keymap; the triples step a bare
      // EditorState with the same plugins, since jsdom DOM updates for every triple overrun the
      // CI timeout.
      const inlineTemplate = EditorState.create({
        doc: editor.schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph" }] }),
        plugins: editor.state.plugins,
      });
      const { onExitComment } = codeCursorOptions(editor);

      for (const triple of allTriples(INLINE_SEGMENTS)) {
        const doc = editor.schema.nodeFromJSON({ type: "doc", content: buildParagraph(triple) });
        const view = headlessView(
          inlineTemplate.apply(
            inlineTemplate.tr.replaceWith(0, inlineTemplate.doc.content.size, doc.content),
          ),
        );
        const walker: ParagraphWalker = {
          get state() {
            return view.state;
          },
          dispatch: (tr) => view.dispatch(tr),
          step: (direction) =>
            inlineCodeCursorArrow(view.state, view, direction, {
              hiddenComments: false,
              onExitComment,
            }) || dispatchNative(view, nativeHorizontalStep(view.state, direction)),
        };
        walkBothWays(walker, triple.map((s) => s.name).join(" + "));
      }
    });
    it("all 49 inline pairs: typing at every reachable stop lands with the exact mark activeCodeRun reports", () => {
      for (const pair of allPairs(INLINE_SEGMENTS)) {
        const label = pair.map((s) => s.name).join(" + ");
        const content = buildParagraph(pair);
        setDoc(editor, content, "collapsed");
        const para = editor.state.doc.firstChild;
        if (!para) throw new Error(`[${label}] missing paragraph`);
        const maxSteps = para.content.size * 4 + 8;

        // Collect each reachable stop once, then verify typing at each stop directly.
        const reachable: Array<{ pos: number; marks: readonly PMMark[] | null; sig: string }> = [
          {
            pos: editor.state.selection.from,
            marks: editor.state.storedMarks,
            sig: stopSignature(editor.state),
          },
        ];
        for (let step = 0; step < maxSteps; step++) {
          if (!stepHorizontalInParagraph(editor, 1)) break;
          reachable.push({
            pos: editor.state.selection.from,
            marks: editor.state.storedMarks,
            sig: stopSignature(editor.state),
          });
        }

        for (let stopIndex = 0; stopIndex < reachable.length; stopIndex++) {
          const stop = reachable[stopIndex];
          setDoc(editor, content, "collapsed");
          setCaret(editor, stop.pos, stop.marks);
          expect(stopSignature(editor.state), `[${label}] stop ${stopIndex} not restored`).toBe(
            stop.sig,
          );
          const expectedMark = activeMarkId(editor.state);

          typeChar(editor, "x");

          const $after = editor.state.selection.$from;
          const insertedNode = $after.nodeBefore;
          expect(
            insertedNode?.isText && insertedNode.text?.endsWith("x"),
            `[${label}] stop ${stopIndex} (${stop.sig}): typed 'x' not found before caret`,
          ).toBe(true);
          const actualCodeMark = insertedNode?.marks.find((m) => m.type.spec.code) ?? null;
          expect(
            markIdentity(actualCodeMark),
            `[${label}] stop ${stopIndex} (${stop.sig}): typed mark mismatch`,
          ).toBe(expectedMark);
        }
      }
    });
  });

  // ─── 2. Inline clean edge unwrap & zero orphaned storedMarks ────────────────

  describe("2. inline clean edge unwrap & zero orphaned storedMarks", () => {
    type MarkCase = {
      name: string;
      nodes: (text: string) => JSONContent[];
      expectedUnwrappedText: (text: string) => string;
    };

    const MARK_CASES: readonly MarkCase[] = [
      {
        name: "code",
        nodes: (text) => [{ type: "text", text, marks: [{ type: "code" }] }],
        expectedUnwrappedText: (text) => text,
      },
      {
        name: "inline_comment:html",
        nodes: (text) => [
          { type: "text", text, marks: [{ type: "inline_comment", attrs: { syntax: "html" } }] },
        ],
        expectedUnwrappedText: (text) => text,
      },
      {
        name: "inline_comment:obsidian",
        nodes: (text) => [
          {
            type: "text",
            text,
            marks: [{ type: "inline_comment", attrs: { syntax: "obsidian" } }],
          },
        ],
        expectedUnwrappedText: (text) => text,
      },
      {
        name: "code+strong",
        nodes: (text) => [
          { type: "text", text: text.slice(0, 1), marks: [{ type: "code" }] },
          { type: "text", text: text.slice(1), marks: [{ type: "code" }, { type: "strong" }] },
        ],
        expectedUnwrappedText: (text) => text,
      },
    ];

    const CONTEXTS: ReadonlyArray<{
      name: string;
      before: JSONContent[];
      after: JSONContent[];
    }> = [
      { name: "alone", before: [], after: [] },
      { name: "plain-before", before: [{ type: "text", text: "pre " }], after: [] },
      { name: "plain-after", before: [], after: [{ type: "text", text: " post" }] },
      {
        name: "surrounded",
        before: [{ type: "text", text: "pre " }],
        after: [{ type: "text", text: " post" }],
      },
    ];

    it("Backspace at offset 0 unwraps cleanly, keeps caret at start, and clears storedMarks", () => {
      for (const mc of MARK_CASES) {
        for (const ctx of CONTEXTS) {
          const content: JSONContent[] = [
            { type: "paragraph", content: [...ctx.before, ...mc.nodes("hello"), ...ctx.after] },
          ];
          setDoc(editor, content, "collapsed");
          const beforeLen = ctx.before.reduce((n, c) => n + (c.text?.length ?? 0), 0);
          const runStart = 1 + beforeLen;
          const runMark = editor.state.doc
            .resolve(runStart + 1)
            .marks()
            .find((m) => m.type.spec.code);
          if (!runMark) throw new Error(`${mc.name} (${ctx.name}): expected code mark`);

          setCaret(editor, runStart, [runMark]);
          expect(activeCodeRun(editor.state, false)?.from).toBe(runStart);

          expect(pressKey(editor, "Backspace")).toBe(true);

          const label = `${mc.name} (${ctx.name}) Backspace@0`;
          expect(editor.state.selection.from, label).toBe(runStart);
          expect(editor.state.storedMarks, label).toEqual([]);
          expect(activeCodeRun(editor.state, false), label).toBeNull();
          expect(editor.state.doc.textContent, label).toContain(mc.expectedUnwrappedText("hello"));
        }
      }
    });

    it("Delete at end unwraps cleanly, keeps caret at end, and clears storedMarks", () => {
      for (const mc of MARK_CASES) {
        for (const ctx of CONTEXTS) {
          const content: JSONContent[] = [
            { type: "paragraph", content: [...ctx.before, ...mc.nodes("hello"), ...ctx.after] },
          ];
          setDoc(editor, content, "collapsed");
          const beforeLen = ctx.before.reduce((n, c) => n + (c.text?.length ?? 0), 0);
          const runStart = 1 + beforeLen;
          const runEnd = runStart + 5;
          const runMark = editor.state.doc
            .resolve(runStart + 1)
            .marks()
            .find((m) => m.type.spec.code);
          if (!runMark) throw new Error(`${mc.name} (${ctx.name}): expected code mark`);

          setCaret(editor, runEnd, [runMark]);
          expect(activeCodeRun(editor.state, false)?.to).toBe(runEnd);

          expect(pressKey(editor, "Delete")).toBe(true);

          const label = `${mc.name} (${ctx.name}) Delete@end`;
          expect(editor.state.selection.from, label).toBe(runEnd);
          expect(editor.state.storedMarks, label).toEqual([]);
          expect(activeCodeRun(editor.state, false), label).toBeNull();
          expect(editor.state.doc.textContent, label).toContain(mc.expectedUnwrappedText("hello"));
        }
      }
    });

    it("deleting the last char of a 1-char code/inline_comment (or empty ZWS comment) leaves no orphaned code/comment mark", () => {
      const oneCharCases: Array<{ name: string; node: JSONContent }> = [
        { name: "code(1)", node: { type: "text", text: "z", marks: [{ type: "code" }] } },
        {
          name: "html(1)",
          node: {
            type: "text",
            text: "z",
            marks: [{ type: "inline_comment", attrs: { syntax: "html" } }],
          },
        },
        {
          name: "obsidian(1)",
          node: {
            type: "text",
            text: "z",
            marks: [{ type: "inline_comment", attrs: { syntax: "obsidian" } }],
          },
        },
        {
          name: "empty_html_zws",
          node: {
            type: "text",
            text: EMPTY_INLINE_COMMENT_PLACEHOLDER,
            marks: [{ type: "inline_comment", attrs: { syntax: "html" } }],
          },
        },
        {
          name: "empty_obsidian_zws",
          node: {
            type: "text",
            text: EMPTY_INLINE_COMMENT_PLACEHOLDER,
            marks: [{ type: "inline_comment", attrs: { syntax: "obsidian" } }],
          },
        },
      ];

      for (const tc of oneCharCases) {
        for (const ctx of CONTEXTS) {
          for (const key of ["Backspace", "Delete"] as const) {
            const content: JSONContent[] = [
              { type: "paragraph", content: [...ctx.before, tc.node, ...ctx.after] },
            ];
            setDoc(editor, content, "collapsed");
            const beforeLen = ctx.before.reduce((n, c) => n + (c.text?.length ?? 0), 0);
            const runStart = 1 + beforeLen;
            const runEnd = runStart + 1;
            const runMark = editor.state.doc
              .resolve(runStart + 1)
              .marks()
              .find((m) => m.type.spec.code);
            if (!runMark) throw new Error(`${tc.name} (${ctx.name}): expected code mark`);

            // Backspace from runEnd deletes the 1 char backward; Delete from runStart deletes it forward.
            const caretPos = key === "Backspace" ? runEnd : runStart;
            setCaret(editor, caretPos, [runMark]);
            pressDeleteOrNative(editor, key);

            const activeMarks = editor.state.storedMarks ?? editor.state.selection.$from.marks();
            const orphaned = activeMarks.filter((m) => m.type.spec.code);
            expect(
              orphaned,
              `${tc.name} (${ctx.name}) ${key}: orphaned storedMarks ${orphaned.map((m) => m.type.name)}`,
            ).toEqual([]);
          }
        }
      }
    });
  });

  // ─── 3. Block-boundary safety & Hidden-mode invariant ──────────────────────

  type BlockKind = {
    name: string;
    fenced: boolean;
    hiddenInHiddenMode: boolean;
    empty: boolean;
    nested: boolean;
    node: JSONContent;
  };

  const BLOCK_KINDS: readonly BlockKind[] = [
    {
      name: "paragraph",
      fenced: false,
      hiddenInHiddenMode: false,
      empty: false,
      nested: false,
      node: { type: "paragraph", content: [{ type: "text", text: "para" }] },
    },
    {
      name: "empty_paragraph",
      fenced: false,
      hiddenInHiddenMode: false,
      empty: true,
      nested: false,
      node: { type: "paragraph" },
    },
    {
      name: "code_block",
      fenced: true,
      hiddenInHiddenMode: false,
      empty: false,
      nested: false,
      node: {
        type: "code_block",
        attrs: { language: "ts" },
        content: [{ type: "text", text: "code" }],
      },
    },
    {
      name: "comment_block",
      fenced: true,
      hiddenInHiddenMode: true,
      empty: false,
      nested: false,
      node: {
        type: "comment_block",
        attrs: { syntax: "html" },
        content: [{ type: "text", text: "note" }],
      },
    },
    {
      name: "nested_code_block",
      fenced: true,
      hiddenInHiddenMode: false,
      empty: false,
      nested: true,
      node: {
        type: "code_block",
        attrs: { language: "ts", path: "-", kind: "bullet", marker: "item" },
        content: [{ type: "text", text: "ncode" }],
      },
    },
    {
      name: "nested_comment_block",
      fenced: true,
      hiddenInHiddenMode: true,
      empty: false,
      nested: true,
      node: {
        type: "comment_block",
        attrs: { syntax: "html", path: "-", kind: "bullet", marker: "item" },
        content: [{ type: "text", text: "nnote" }],
      },
    },
  ];

  describe("3. block-boundary safety & hidden-mode invariant", () => {
    function stepBlockArrow(
      key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
      direction: -1 | 1,
    ): void {
      if (pressKey(editor, key)) return;
      dispatchNative(editor.view, nativeBlockStep(editor.state, direction));
    }

    it("hidden mode: no ArrowUp/Down/Left/Right from any visible block ever lands inside comment_block (all pairs & triples)", () => {
      const checks: ReadonlyArray<{
        edge: "start" | "end";
        key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";
        dir: -1 | 1;
        vertical: boolean;
      }> = [
        { edge: "start", key: "ArrowUp", dir: -1, vertical: true },
        { edge: "start", key: "ArrowLeft", dir: -1, vertical: false },
        { edge: "end", key: "ArrowDown", dir: 1, vertical: true },
        { edge: "end", key: "ArrowRight", dir: 1, vertical: false },
      ];

      // Pairs run through the full EditorView + TipTap keymap stack + DOM NodeViews.
      for (const blocks of allPairs(BLOCK_KINDS)) {
        if (!blocks.some((b) => b.hiddenInHiddenMode)) continue;
        if (!blocks.some((b) => !b.hiddenInHiddenMode)) continue;
        const label = blocks.map((b) => b.name).join(" | ");
        const content = blocks.map((b) => b.node);
        setDoc(editor, content, "hidden");
        let baseDoc = editor.state.doc;
        let positions = blockPositions(editor);

        for (let idx = 0; idx < blocks.length; idx++) {
          if (blocks[idx].hiddenInHiddenMode) continue;

          for (const check of checks) {
            if (editor.state.doc !== baseDoc) {
              setDoc(editor, content, "hidden");
              baseDoc = editor.state.doc;
              positions = blockPositions(editor);
            }
            const bp = positions[idx];
            const node = editor.state.doc.child(idx);
            const caretPos = check.edge === "start" ? bp.pos + 1 : bp.pos + 1 + node.content.size;
            setCaret(editor, caretPos);

            stepBlockArrow(check.key, check.dir);

            expect(
              editor.state.selection.$from.parent.type.name,
              `[${label}] from block ${idx} (${blocks[idx].name}) ${check.key} landed in comment_block`,
            ).not.toBe("comment_block");
          }
        }
      }

      // Triples step a bare EditorState with the same plugins: building jsdom NodeViews for
      // every triple overruns the CI timeout.
      const hiddenSeed = EditorState.create({
        doc: editor.schema.nodeFromJSON({ type: "doc", content: [{ type: "paragraph" }] }),
        plugins: editor.state.plugins,
      });
      const hiddenTemplate = hiddenSeed.apply(
        hiddenSeed.tr.setMeta(inlineCommentDisplayKey, { display: "hidden" }),
      );
      for (const blocks of allTriples(BLOCK_KINDS)) {
        if (!blocks.some((b) => b.hiddenInHiddenMode)) continue;
        if (!blocks.some((b) => !b.hiddenInHiddenMode)) continue;
        const label = blocks.map((b) => b.name).join(" | ");
        const doc = editor.schema.nodeFromJSON({
          type: "doc",
          content: blocks.map((b) => b.node),
        });
        const baseState = hiddenTemplate.apply(
          hiddenTemplate.tr.replaceWith(0, hiddenTemplate.doc.content.size, doc.content),
        );
        const positions: Array<{ pos: number; size: number }> = [];
        let offset = 0;
        doc.forEach((child) => {
          positions.push({ pos: offset, size: child.content.size });
          offset += child.nodeSize;
        });

        for (let idx = 0; idx < blocks.length; idx++) {
          if (blocks[idx].hiddenInHiddenMode) continue;
          const bp = positions[idx];

          for (const check of checks) {
            const caretPos = check.edge === "start" ? bp.pos + 1 : bp.pos + 1 + bp.size;
            const view = headlessView(
              baseState.apply(
                baseState.tr.setSelection(TextSelection.create(baseState.doc, caretPos)),
              ),
            );
            if (
              !stepAcrossBlockBoundary(view, check.dir, check.vertical, { hiddenComments: true })
            ) {
              dispatchNative(view, nativeBlockStep(view.state, check.dir));
            }

            expect(
              view.state.selection.$from.parent.type.name,
              `[${label}] from block ${idx} (${blocks[idx].name}) ${check.key} landed in comment_block`,
            ).not.toBe("comment_block");
          }
        }
      }
    });

    it("Backspace/Delete (plain, Alt, Mod) never silently merges different block types across fence boundaries, deletes empty neighbor paragraphs cleanly, and unwraps fences preserving nesting", () => {
      const modifiers: ReadonlyArray<{ name: string; init: KeyboardEventInit; plain: boolean }> = [
        { name: "plain", init: {}, plain: true },
        { name: "Alt", init: { altKey: true }, plain: false },
        { name: "Mod", init: MOD_KEY, plain: false },
      ];

      for (const display of ["collapsed", "hidden"] as const) {
        for (const [a, b] of allPairs(BLOCK_KINDS)) {
          if (!a.fenced && !b.fenced) continue;
          const label = `${display} [${a.name} | ${b.name}]`;

          // Case A: From B start, press Backspace (plain / Alt / Mod)
          for (const mod of modifiers) {
            if (display === "hidden" && b.hiddenInHiddenMode) continue;
            setDoc(editor, [a.node, b.node], display);
            const positions = blockPositions(editor);
            const bStart = positions[1].pos + 1;
            const origBAttrs = editor.state.doc.child(1).attrs;
            const origAText = editor.state.doc.child(0).textContent;
            const origBText = editor.state.doc.child(1).textContent;
            setCaret(editor, bStart);

            pressKey(editor, "Backspace", mod.init);

            if (mod.plain && b.fenced) {
              // Plain Backspace at offset 0 of any fenced block unwraps cleanly, preserving nesting.
              expect(editor.state.doc.childCount, `${label} B plain Backspace`).toBe(2);
              const unwrapped = editor.state.doc.child(1);
              expect(unwrapped.type.name, `${label} B plain Backspace`).toBe("paragraph");
              expect(unwrapped.textContent, `${label} B plain Backspace`).toBe(origBText);
              expect(unwrapped.attrs.path, `${label} B nesting preserved`).toBe(origBAttrs.path);
              expect(unwrapped.attrs.kind, `${label} B nesting kind`).toBe(origBAttrs.kind);
              expect(unwrapped.attrs.marker, `${label} B nesting marker`).toBe(origBAttrs.marker);
            } else if (b.empty && a.fenced) {
              // Empty paragraph beside a fence deletes cleanly.
              expect(editor.state.doc.childCount, `${label} B(${mod.name}) empty delete`).toBe(1);
              expect(editor.state.doc.child(0).type.name, `${label} B(${mod.name})`).toBe(
                a.node.type,
              );
              expect(editor.state.doc.child(0).textContent, `${label} B(${mod.name})`).toBe(
                origAText,
              );
            } else if (a.node.type !== b.node.type) {
              // Cross-type boundary: never silently merge different block types.
              expect(editor.state.doc.childCount, `${label} B(${mod.name}) no merge`).toBe(2);
              expect(editor.state.doc.child(0).type.name, `${label} B(${mod.name})`).toBe(
                a.node.type,
              );
              expect(editor.state.doc.child(1).type.name, `${label} B(${mod.name})`).toBe(
                b.node.type,
              );
              expect(editor.state.doc.child(0).textContent, `${label} B(${mod.name})`).toBe(
                origAText,
              );
              expect(editor.state.doc.child(1).textContent, `${label} B(${mod.name})`).toBe(
                origBText,
              );
            }
          }

          // Case B: From A end, press Delete (plain / Alt / Mod)
          for (const mod of modifiers) {
            if (display === "hidden" && a.hiddenInHiddenMode) continue;
            setDoc(editor, [a.node, b.node], display);
            const positions = blockPositions(editor);
            const aNode = editor.state.doc.child(0);
            const aEnd = positions[0].pos + 1 + aNode.content.size;
            const origAAttrs = aNode.attrs;
            const origAText = aNode.textContent;
            const origBText = editor.state.doc.child(1).textContent;
            setCaret(editor, aEnd);

            pressKey(editor, "Delete", mod.init);

            if (mod.plain && a.fenced) {
              // Plain Delete at end of a fenced block unwraps it cleanly, preserving nesting.
              expect(editor.state.doc.childCount, `${label} A plain Delete`).toBe(2);
              const unwrapped = editor.state.doc.child(0);
              expect(unwrapped.type.name, `${label} A plain Delete`).toBe("paragraph");
              expect(unwrapped.textContent, `${label} A plain Delete`).toBe(origAText);
              expect(unwrapped.attrs.path, `${label} A nesting preserved`).toBe(origAAttrs.path);
              expect(unwrapped.attrs.kind, `${label} A nesting kind`).toBe(origAAttrs.kind);
              expect(unwrapped.attrs.marker, `${label} A nesting marker`).toBe(origAAttrs.marker);
            } else if (a.empty && b.fenced) {
              // Empty paragraph beside a fence deletes cleanly.
              expect(editor.state.doc.childCount, `${label} A(${mod.name}) empty delete`).toBe(1);
              expect(editor.state.doc.child(0).type.name, `${label} A(${mod.name})`).toBe(
                b.node.type,
              );
              expect(editor.state.doc.child(0).textContent, `${label} A(${mod.name})`).toBe(
                origBText,
              );
            } else if (a.node.type !== b.node.type) {
              // Cross-type boundary: never silently merge different block types.
              expect(editor.state.doc.childCount, `${label} A(${mod.name}) no merge`).toBe(2);
              expect(editor.state.doc.child(0).type.name, `${label} A(${mod.name})`).toBe(
                a.node.type,
              );
              expect(editor.state.doc.child(1).type.name, `${label} A(${mod.name})`).toBe(
                b.node.type,
              );
              expect(editor.state.doc.child(0).textContent, `${label} A(${mod.name})`).toBe(
                origAText,
              );
              expect(editor.state.doc.child(1).textContent, `${label} A(${mod.name})`).toBe(
                origBText,
              );
            }
          }
        }
      }
    });

    it("seam-only range selection across a fence boundary collapses without merging on Backspace/Delete", () => {
      for (const [a, b] of allPairs(BLOCK_KINDS)) {
        if (!a.fenced && !b.fenced) continue;
        for (const key of ["Backspace", "Delete"] as const) {
          for (const init of [{}, { altKey: true }, MOD_KEY]) {
            setDoc(editor, [a.node, b.node], "collapsed");
            const positions = blockPositions(editor);
            const aEnd = positions[0].pos + 1 + editor.state.doc.child(0).content.size;
            const bStart = positions[1].pos + 1;
            const origAText = editor.state.doc.child(0).textContent;
            const origBText = editor.state.doc.child(1).textContent;

            editor.view.dispatch(
              editor.state.tr.setSelection(TextSelection.create(editor.state.doc, aEnd, bStart)),
            );
            expect(editor.state.selection.empty).toBe(false);

            pressKey(editor, key, init);

            const label = `seam [${a.name} | ${b.name}] ${key} ${JSON.stringify(init)}`;
            expect(editor.state.selection.empty, label).toBe(true);
            expect(editor.state.doc.childCount, label).toBe(2);
            expect(editor.state.doc.child(0).type.name, label).toBe(a.node.type);
            expect(editor.state.doc.child(1).type.name, label).toBe(b.node.type);
            expect(editor.state.doc.child(0).textContent, label).toBe(origAText);
            expect(editor.state.doc.child(1).textContent, label).toBe(origBText);
          }
        }
      }
    });

    it("nested code_block and comment_block: Enter inserts newline (never splits), triple-Enter and Mod-Enter exit preserving nesting", () => {
      const nestingShapes: ReadonlyArray<{
        name: string;
        attrs: Record<string, unknown>;
        expectedExitPath: string;
      }> = [
        {
          name: "bullet",
          attrs: { path: "-", kind: "bullet", marker: "item" },
          expectedExitPath: "-",
        },
        {
          name: "ordered",
          attrs: { path: "-", kind: "ordered", marker: "item" },
          expectedExitPath: "-",
        },
        {
          name: "quote",
          attrs: { path: ">" },
          expectedExitPath: ">",
        },
        {
          name: "quote+bullet",
          attrs: { path: ">-", kind: "bullet", marker: "item" },
          expectedExitPath: ">-",
        },
        {
          name: "task",
          attrs: { path: "-", kind: "bullet", marker: "todo" },
          expectedExitPath: "-",
        },
      ];

      const fenceTypes: ReadonlyArray<{
        type: "code_block" | "comment_block";
        extra: Record<string, unknown>;
      }> = [
        { type: "code_block", extra: { language: "ts" } },
        { type: "comment_block", extra: { syntax: "html" } },
      ];

      for (const fence of fenceTypes) {
        for (const shape of nestingShapes) {
          const label = `${fence.type} (${shape.name})`;
          const node: JSONContent = {
            type: fence.type,
            attrs: { ...fence.extra, ...shape.attrs },
            content: [{ type: "text", text: "line" }],
          };

          // 1. Enter in the middle inserts "\n" and never splits into two blocks.
          setDoc(editor, [node], "expanded");
          setCaret(editor, 3); // "li|ne"
          pressKey(editor, "Enter");
          expect(editor.state.doc.childCount, `${label} mid Enter`).toBe(1);
          expect(editor.state.doc.child(0).type.name, `${label} mid Enter`).toBe(fence.type);
          expect(editor.state.doc.child(0).textContent, `${label} mid Enter`).toBe("li\nne");

          // 2. Triple-Enter at end: 1st & 2nd insert "\n", 3rd exits stripping "\n\n" and preserving nesting.
          setDoc(editor, [node], "expanded");
          setCaret(editor, 5); // "line|"
          pressKey(editor, "Enter");
          expect(editor.state.doc.childCount, `${label} Enter #1`).toBe(1);
          expect(editor.state.doc.child(0).textContent, `${label} Enter #1`).toBe("line\n");

          pressKey(editor, "Enter");
          expect(editor.state.doc.childCount, `${label} Enter #2`).toBe(1);
          expect(editor.state.doc.child(0).textContent, `${label} Enter #2`).toBe("line\n\n");

          pressKey(editor, "Enter");
          expect(editor.state.doc.childCount, `${label} Enter #3 exit`).toBe(2);
          expect(editor.state.doc.child(0).type.name, `${label} Enter #3`).toBe(fence.type);
          expect(editor.state.doc.child(0).textContent, `${label} Enter #3 stripped`).toBe("line");
          const exitPara = editor.state.doc.child(1);
          expect(exitPara.type.name, `${label} Enter #3 para`).toBe("paragraph");
          expect(exitPara.attrs.path, `${label} Enter #3 nesting`).toBe(shape.expectedExitPath);
          expect(editor.state.selection.$from.parent, `${label} Enter #3 caret`).toBe(exitPara);

          // 3. Mod-Enter exits immediately, preserving nesting.
          setDoc(editor, [node], "expanded");
          setCaret(editor, 3);
          pressKey(editor, "Enter", MOD_KEY);
          expect(editor.state.doc.childCount, `${label} Mod-Enter exit`).toBe(2);
          expect(editor.state.doc.child(0).type.name, `${label} Mod-Enter`).toBe(fence.type);
          const modExitPara = editor.state.doc.child(1);
          expect(modExitPara.type.name, `${label} Mod-Enter para`).toBe("paragraph");
          expect(modExitPara.attrs.path, `${label} Mod-Enter nesting`).toBe(shape.expectedExitPath);
          expect(editor.state.selection.$from.parent, `${label} Mod-Enter caret`).toBe(modExitPara);
        }
      }
    });
  });
});
