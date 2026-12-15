import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { ParagraphCheckResult } from "@/core/prose-check";
import { extractEligibleBlocks, mapRawSpanToPmRanges } from "./extract-blocks";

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

function createGutterWidget(blockId: string, result: ParagraphCheckResult): HTMLElement {
  if (result.status === "scoring" || result.status === "queued") {
    const wrap = document.createElement("span");
    wrap.className = "prose-check-gutter-score prose-check-gutter-queued";
    wrap.contentEditable = "false";
    wrap.setAttribute("aria-hidden", "true");
    const dot = document.createElement("span");
    dot.className = result.status === "scoring" ? "prose-check-dot is-active" : "prose-check-dot";
    wrap.appendChild(dot);
    return wrap;
  }

  const pct = Math.round((result.meld?.pAi ?? 0) * 100);
  const band = result.meld?.band ?? "moderate";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.contentEditable = "false";
  btn.className =
    band === "high"
      ? "prose-check-gutter-score prose-check-gutter-high"
      : "prose-check-gutter-score prose-check-gutter-moderate";
  btn.dataset.proseCheckGutter = blockId;
  btn.setAttribute("aria-label", `${pct}% AI signal`);
  btn.title = `${pct}% AI signal`;
  btn.textContent = `${pct}%`;
  return btn;
}

type ExtractedBlock = ReturnType<typeof extractEligibleBlocks>[number];

function blockDecorations(
  block: ExtractedBlock,
  result: ParagraphCheckResult | undefined,
  activeFindingId: string | null,
  isFlashed: boolean,
): Decoration[] {
  const showScored =
    result?.status === "scored" && result.meld !== undefined && result.meld.pAi >= 0.5;
  const showPending = result?.status === "scoring" || result?.status === "queued";
  const decorations: Decoration[] = [];

  if (showScored || showPending || isFlashed) {
    const classes: string[] = [];
    if (showScored || showPending) classes.push("prose-check-has-gutter");
    if (isFlashed) classes.push("prose-check-flash");
    decorations.push(
      Decoration.node(block.pos, block.endPos, {
        class: classes.join(" "),
        "data-prose-check-block": block.blockId,
      }),
    );
  }

  if (!result || (!showScored && !showPending)) return decorations;

  const widgetKey = showScored
    ? `g:${block.blockId}:${Math.round((result.meld?.pAi ?? 0) * 100)}`
    : `g:${block.blockId}:${result.status}`;
  decorations.push(
    Decoration.widget(block.pos + 1, () => createGutterWidget(block.blockId, result), {
      side: -1,
      key: widgetKey,
      ignoreSelection: true,
    }),
  );

  if (!showScored || !result.meld) return decorations;
  const bandClass =
    result.meld.band === "high" ? "prose-check-meld-high" : "prose-check-meld-moderate";
  for (const finding of result.findings) {
    for (const range of mapRawSpanToPmRanges(block, finding.start, finding.end)) {
      decorations.push(
        Decoration.inline(range.from, range.to, {
          class:
            activeFindingId === finding.id
              ? `prose-check-meld ${bandClass} is-active`
              : `prose-check-meld ${bandClass}`,
          "data-prose-check-finding": finding.id,
          "data-prose-check-block": block.blockId,
        }),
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

/** Rebuilds only the paragraphs whose result object changed; the scheduler reuses unchanged ones. */
function patchDecorations(
  doc: PMNode,
  prior: ProseCheckPluginState,
  results: ReadonlyMap<string, ParagraphCheckResult>,
): DecorationSet {
  let decorations = prior.decorations;
  for (const block of extractEligibleBlocks(doc)) {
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
  return decorations;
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
        return { ...prior, decorations: prior.decorations.map(tr.mapping, tr.doc) };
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

export function flashProseCheckBlock(editor: Editor, blockId: string): void {
  if (editor.isDestroyed || !proseCheckPluginKey.get(editor.state)) return;
  const prior = flashTimers.get(editor);
  if (prior) clearTimeout(prior);

  const tr = editor.state.tr.setMeta(proseCheckPluginKey, {
    type: "flash",
    blockId,
  } satisfies ProseCheckMeta);
  tr.setMeta("addToHistory", false);
  editor.view.dispatch(tr);

  requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    const target = extractEligibleBlocks(editor.state.doc).find((b) => b.blockId === blockId);
    if (!target) return;
    const dom = editor.view.nodeDOM(target.pos);
    if (!(dom instanceof HTMLElement)) return;
    const reduceMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    dom.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
  });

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
