import { type Editor, Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { ParagraphCheckResult } from "@/core/prose-check";
import { extractEligibleBlocks, mapRawSpanToPmRanges } from "./extract-blocks";

export type ProseCheckPluginState = {
  showInText: boolean;
  cleanMode: boolean;
  resultsByBlockId: ReadonlyMap<string, ParagraphCheckResult>;
  activeFindingId: string | null;
  flashedBlockId: string | null;
  decorations: DecorationSet;
};

type ProseCheckMeta =
  | {
      type: "sync";
      showInText: boolean;
      cleanMode: boolean;
      resultsByBlockId: ReadonlyMap<string, ParagraphCheckResult>;
      activeFindingId: string | null;
    }
  | {
      type: "flash";
      blockId: string | null;
    };

export const proseCheckPluginKey = new PluginKey<ProseCheckPluginState>("prose-check");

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

function buildDecorations(
  doc: PMNode,
  state: Omit<ProseCheckPluginState, "decorations">,
): DecorationSet {
  const { showInText, cleanMode, resultsByBlockId, activeFindingId, flashedBlockId } = state;
  const blocks = extractEligibleBlocks(doc);
  const decorations: Decoration[] = [];

  for (const block of blocks) {
    const isFlashed = flashedBlockId === block.blockId;
    const result = showInText && !cleanMode ? resultsByBlockId.get(block.blockId) : undefined;
    const showScored =
      result?.status === "scored" && result.meld !== undefined && result.meld.pAi >= 0.5;
    const showPending = result?.status === "scoring" || result?.status === "queued";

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

    if (!result || (!showScored && !showPending)) continue;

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

    if (!showScored || !result.meld) continue;
    const bandClass =
      result.meld.band === "high" ? "prose-check-meld-high" : "prose-check-meld-moderate";

    for (const finding of result.findings) {
      const ranges = mapRawSpanToPmRanges(block, finding.start, finding.end);
      for (const range of ranges) {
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
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

/** Collects eligible blockIds touched by any step in `tr`. */
export function touchedBlockIdsInTransaction(tr: Transaction): Set<string> {
  const touched = new Set<string>();
  if (!tr.docChanged) return touched;

  const changedRanges: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < tr.mapping.maps.length; i += 1) {
    const stepMap = tr.mapping.maps[i];
    const tail = tr.mapping.slice(i + 1);
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      changedRanges.push({
        from: tail.map(newStart, -1),
        to: tail.map(newEnd, 1),
      });
    });
  }

  if (changedRanges.length === 0) return touched;

  tr.doc.forEach((node, offset) => {
    const id = node.attrs.id;
    if (typeof id !== "string" || id.length === 0) return;
    const nodeEnd = offset + node.nodeSize;
    for (const range of changedRanges) {
      if (range.from <= nodeEnd && range.to >= offset) {
        touched.add(id);
        break;
      }
    }
  });

  return touched;
}

export function createProseCheckPlugin(): Plugin<ProseCheckPluginState> {
  return new Plugin<ProseCheckPluginState>({
    key: proseCheckPluginKey,
    state: {
      init: (): ProseCheckPluginState => ({
        showInText: false,
        cleanMode: false,
        resultsByBlockId: new Map(),
        activeFindingId: null,
        flashedBlockId: null,
        decorations: DecorationSet.empty,
      }),
      apply(tr, prior): ProseCheckPluginState {
        const meta = tr.getMeta(proseCheckPluginKey) as ProseCheckMeta | undefined;
        if (meta?.type === "sync") {
          const nextBase = {
            showInText: meta.showInText,
            cleanMode: meta.cleanMode,
            resultsByBlockId: meta.resultsByBlockId,
            activeFindingId: meta.activeFindingId,
            flashedBlockId: prior.flashedBlockId,
          };
          return {
            ...nextBase,
            decorations: buildDecorations(tr.doc, nextBase),
          };
        }

        if (meta?.type === "flash") {
          const nextBase = {
            ...prior,
            flashedBlockId: meta.blockId,
          };
          return {
            ...nextBase,
            decorations: buildDecorations(tr.doc, nextBase),
          };
        }

        if (!tr.docChanged) return prior;

        const touched = touchedBlockIdsInTransaction(tr);
        let clearedAny = false;
        let nextResults = prior.resultsByBlockId;

        if (touched.size > 0 && prior.resultsByBlockId.size > 0) {
          for (const id of touched) {
            if (prior.resultsByBlockId.has(id)) {
              if (!clearedAny) {
                nextResults = new Map(prior.resultsByBlockId);
                clearedAny = true;
              }
              (nextResults as Map<string, ParagraphCheckResult>).delete(id);
            }
          }
        }

        if (clearedAny) {
          const nextBase = {
            showInText: prior.showInText,
            cleanMode: prior.cleanMode,
            resultsByBlockId: nextResults,
            activeFindingId: prior.activeFindingId,
            flashedBlockId: prior.flashedBlockId,
          };
          return {
            ...nextBase,
            decorations: buildDecorations(tr.doc, nextBase),
          };
        }

        return {
          ...prior,
          decorations: prior.decorations.map(tr.mapping, tr.doc),
        };
      },
    },
    props: {
      decorations: (state) =>
        proseCheckPluginKey.getState(state)?.decorations ?? DecorationSet.empty,
    },
  });
}

export const ProseCheckExtension = Extension.create({
  name: "proseCheck",
  addProseMirrorPlugins() {
    return [createProseCheckPlugin()];
  },
});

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

export function syncProseCheckDecorations(
  editor: Editor,
  params: {
    showInText: boolean;
    cleanMode: boolean;
    resultsByBlockId: ReadonlyMap<string, ParagraphCheckResult>;
    activeFindingId: string | null;
  },
): void {
  if (editor.isDestroyed || !proseCheckPluginKey.get(editor.state)) return;
  const tr = editor.state.tr.setMeta(proseCheckPluginKey, {
    type: "sync",
    ...params,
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

  // Scroll the paragraph into view smoothly
  requestAnimationFrame(() => {
    if (editor.isDestroyed) return;
    const blocks = extractEligibleBlocks(editor.state.doc);
    const target = blocks.find((b) => b.blockId === blockId);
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
