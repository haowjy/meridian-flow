import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { isParagraphFlagged, type ParagraphCheckResult } from "@/core/prose-check";
import {
  extractEligibleBlocks,
  isEligibleProseParagraph,
  mapRawSpanToPmRanges,
} from "./extract-blocks";

type DisplayInput = {
  /** Show in text is on and the view isn't Clean prose. */
  marks: boolean;
  results: ReadonlyMap<string, ParagraphCheckResult>;
  activeFindingId: string | null;
};

type ProseCheckPluginState = DisplayInput & {
  flashedBlockId: string | null;
  decorations: DecorationSet;
};

type ProseCheckMeta = ({ type: "sync" } & DisplayInput) | { type: "flash"; blockId: string | null };

const proseCheckPluginKey = new PluginKey<ProseCheckPluginState>("prose-check");

const FLASH_DURATION_MS = 1_400;
const flashTimers = new WeakMap<Editor, ReturnType<typeof setTimeout>>();

type ExtractedBlock = ReturnType<typeof extractEligibleBlocks>[number];

function blockDecorations(
  block: ExtractedBlock,
  result: ParagraphCheckResult | undefined,
  activeFindingId: string | null,
  isFlashed: boolean,
): Decoration[] {
  const decorations: Decoration[] = [];

  if (isFlashed) {
    decorations.push(
      Decoration.node(
        block.pos,
        block.endPos,
        { class: "prose-check-flash" },
        { blockId: block.blockId },
      ),
    );
  }

  if (!isParagraphFlagged(result)) return decorations;
  const bandClass =
    result.meld.band === "high" ? "prose-check-squiggle-high" : "prose-check-squiggle-moderate";
  for (const finding of result.findings) {
    for (const range of mapRawSpanToPmRanges(block, finding.start, finding.end)) {
      decorations.push(
        Decoration.inline(
          range.from,
          range.to,
          {
            class:
              activeFindingId === finding.id
                ? `prose-check-squiggle ${bandClass} is-active`
                : `prose-check-squiggle ${bandClass}`,
            "data-prose-check-finding": finding.id,
            "data-prose-check-block": block.blockId,
          },
          { blockId: block.blockId, findingId: finding.id },
        ),
      );
    }
  }
  return decorations;
}

function buildDecorations(
  doc: PMNode,
  state: Omit<ProseCheckPluginState, "decorations">,
): DecorationSet {
  const { marks, results, activeFindingId, flashedBlockId } = state;
  if (!marks && !flashedBlockId) return DecorationSet.empty;
  const decorations: Decoration[] = [];
  for (const block of extractEligibleBlocks(doc)) {
    const result = marks ? results.get(block.blockId) : undefined;
    decorations.push(
      ...blockDecorations(block, result, activeFindingId, flashedBlockId === block.blockId),
    );
  }
  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

/** Rebuilds only paragraphs whose result changed and clears blocks that left the eligible set. */
function patchDecorations(
  doc: PMNode,
  prior: ProseCheckPluginState,
  results: ReadonlyMap<string, ParagraphCheckResult>,
): DecorationSet {
  let decorations = prior.decorations;
  const eligibleIds = new Set<string>();
  for (const block of extractEligibleBlocks(doc)) {
    eligibleIds.add(block.blockId);
    const result = results.get(block.blockId);
    if (result === prior.results.get(block.blockId)) continue;
    // Inside the node only: `find` includes decorations touching the bounds, like the neighbour's.
    decorations = decorations.remove(decorations.find(block.pos + 1, block.endPos - 1));
    decorations = decorations.add(
      doc,
      blockDecorations(
        block,
        result,
        prior.activeFindingId,
        prior.flashedBlockId === block.blockId,
      ),
    );
  }
  let removedIds: Set<string> | null = null;
  for (const blockId of prior.results.keys()) {
    if (!eligibleIds.has(blockId)) {
      removedIds ??= new Set();
      removedIds.add(blockId);
    }
  }
  if (removedIds) {
    const dropped = removedIds;
    decorations = decorations.remove(
      decorations.find(undefined, undefined, (spec) => dropped.has(spec.blockId)),
    );
  }
  return decorations;
}

function stripIneligibleTouched(tr: Transaction, decorations: DecorationSet): DecorationSet {
  if (decorations === DecorationSet.empty) return decorations;
  const size = tr.doc.content.size;
  let next = decorations;
  for (let i = 0; i < tr.mapping.maps.length; i += 1) {
    const map = tr.mapping.maps[i];
    if (!map) continue;
    const tail = tr.mapping.slice(i + 1);
    map.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, Math.min(size, tail.map(newStart, -1) - 1));
      const to = Math.max(from, Math.min(size, tail.map(newEnd, 1) + 1));
      tr.doc.nodesBetween(from, to, (node, pos) => {
        if (!isEligibleProseParagraph(node) && node.nodeSize >= 2) {
          next = next.remove(next.find(pos + 1, pos + node.nodeSize - 1));
        }
        return false;
      });
    });
  }
  return next;
}

function createProseCheckPlugin(): Plugin<ProseCheckPluginState> {
  return new Plugin<ProseCheckPluginState>({
    key: proseCheckPluginKey,
    state: {
      init: (): ProseCheckPluginState => ({
        marks: false,
        results: new Map(),
        activeFindingId: null,
        flashedBlockId: null,
        decorations: DecorationSet.empty,
      }),
      apply(tr, prior): ProseCheckPluginState {
        const meta = tr.getMeta(proseCheckPluginKey) as ProseCheckMeta | undefined;
        if (
          meta?.type === "sync" &&
          meta.marks &&
          prior.marks &&
          meta.activeFindingId === prior.activeFindingId
        ) {
          return {
            ...prior,
            results: meta.results,
            decorations: patchDecorations(tr.doc, prior, meta.results),
          };
        }
        if (meta) {
          const next =
            meta.type === "sync"
              ? {
                  marks: meta.marks,
                  results: meta.results,
                  activeFindingId: meta.activeFindingId,
                  flashedBlockId: prior.flashedBlockId,
                }
              : { ...prior, flashedBlockId: meta.blockId };
          return { ...next, decorations: buildDecorations(tr.doc, next) };
        }
        if (!tr.docChanged || prior.decorations === DecorationSet.empty) return prior;
        // The edited paragraph's marks map with it until the scheduler sends its new result.
        const mapped = prior.decorations.map(tr.mapping, tr.doc);
        return { ...prior, decorations: stripIneligibleTouched(tr, mapped) };
      },
    },
    props: {
      decorations: (state) =>
        proseCheckPluginKey.getState(state)?.decorations ?? DecorationSet.empty,
    },
  });
}

export function attachProseCheckPlugin(editor: Editor): () => void {
  if (!proseCheckPluginKey.get(editor.state)) {
    editor.registerPlugin(createProseCheckPlugin());
  }
  return () => {
    const timer = flashTimers.get(editor);
    if (timer) {
      clearTimeout(timer);
      flashTimers.delete(editor);
    }
    if (!editor.isDestroyed && proseCheckPluginKey.get(editor.state)) {
      editor.unregisterPlugin(proseCheckPluginKey);
    }
  };
}

export type FindingRef = { blockId: string; findingId: string };

/** The underlined finding the caret sits in, if any. */
export function proseCheckFindingAt(state: EditorState): FindingRef | null {
  const decorations = proseCheckPluginKey.getState(state)?.decorations;
  const head = state.selection.head;
  const [hit] = decorations?.find(head, head, (spec) => Boolean(spec.findingId)) ?? [];
  return hit ? { blockId: hit.spec.blockId, findingId: hit.spec.findingId } : null;
}

/** Dispatches only when what the marks show changed; with Show in text off nothing is dispatched. */
export function syncProseCheckDecorations(editor: Editor, input: DisplayInput): void {
  if (editor.isDestroyed) return;
  const prior = proseCheckPluginKey.getState(editor.state);
  if (!prior) return;
  const unchanged = input.marks
    ? prior.marks &&
      prior.results === input.results &&
      prior.activeFindingId === input.activeFindingId
    : !prior.marks;
  if (unchanged) return;
  const tr = editor.state.tr.setMeta(proseCheckPluginKey, {
    type: "sync",
    ...input,
  } satisfies ProseCheckMeta);
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);
}

export type JumpTargetOptions = {
  span?: { start: number; end: number };
  /** True when the editor should take focus; false when a finding popover will take focus instead. */
  focusEditor?: boolean;
  /** Instant scroll when a popover mounts right after, so it anchors to the scrolled rect. */
  instant?: boolean;
};

/** Flashes the paragraph, scrolls to it, and optionally places the caret on a flagged phrase. */
export function jumpToProseCheckTarget(
  editor: Editor,
  blockId: string,
  options?: JumpTargetOptions,
): void {
  if (editor.isDestroyed || !proseCheckPluginKey.get(editor.state)) return;
  const prior = flashTimers.get(editor);
  if (prior) clearTimeout(prior);

  const tr = editor.state.tr.setMeta(proseCheckPluginKey, {
    type: "flash",
    blockId,
  } satisfies ProseCheckMeta);
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);

  const target = extractEligibleBlocks(editor.state.doc).find((b) => b.blockId === blockId);
  if (target) {
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = options?.instant || reduceMotion ? "auto" : "smooth";
    const from = options?.span
      ? mapRawSpanToPmRanges(target, options.span.start, options.span.end)[0]?.from
      : undefined;
    if (from !== undefined) {
      const view = editor.view;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, from)));
      if (options?.focusEditor !== false) view.focus();
      const { node } = view.domAtPos(from);
      const anchor = node instanceof HTMLElement ? node : node.parentElement;
      anchor?.scrollIntoView({ block: "center", behavior });
    } else {
      const dom = editor.view.nodeDOM(target.pos);
      if (dom instanceof HTMLElement) {
        dom.scrollIntoView({ block: "center", behavior });
      }
    }
  }

  flashTimers.set(
    editor,
    setTimeout(() => {
      flashTimers.delete(editor);
      if (editor.isDestroyed || !proseCheckPluginKey.get(editor.state)) return;
      const clearTr = editor.state.tr.setMeta(proseCheckPluginKey, {
        type: "flash",
        blockId: null,
      } satisfies ProseCheckMeta);
      clearTr.setMeta("addToHistory", false);
      editor.view.dispatch(clearTr);
    }, FLASH_DURATION_MS),
  );
}
