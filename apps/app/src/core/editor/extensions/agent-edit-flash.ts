import { STRUCTURE_KEY } from "@meridian/document-model";
import { remoteAuthors } from "@meridian/loro-prosemirror";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { findBlock } from "../loro-points";

export const FLASH_MS = 1800;

const key = new PluginKey<DecorationSet>("agentEditFlash");
const EXPIRE = "expire";

function agentRanges(tr: Transaction): { from: number; to: number }[] {
  const authors = remoteAuthors(tr);
  if (!authors) return [];
  const ranges: { from: number; to: number }[] = [];
  for (const id of authors.keys()) {
    if (id === STRUCTURE_KEY) continue;
    const after = findBlock(tr.doc, id);
    if (!after?.node.isTextblock) continue;
    const start = after.pos + 1;
    const before = findBlock(tr.before, id);
    if (!before) {
      ranges.push({ from: start, to: start + after.node.content.size });
      continue;
    }
    const from = before.node.content.findDiffStart(after.node.content);
    const end = before.node.content.findDiffEnd(after.node.content);
    if (from === null || !end) continue;
    ranges.push({ from: start + from, to: start + Math.max(from, end.b) });
  }
  return ranges.filter((range) => range.from < range.to);
}

function flash(from: number, to: number, at: number, now: number): Decoration {
  // A span redrawn by typing would restart its fade without a negative delay.
  const style = `--agent-flash-ms: ${FLASH_MS}ms; animation-delay: ${at - now}ms`;
  return Decoration.inline(from, to, { class: "meridian-agent-flash", style }, { at });
}

function resumed(set: DecorationSet, doc: Transaction["doc"]): DecorationSet {
  const shown = set.find();
  if (shown.length === 0) return set;
  const now = performance.now();
  return DecorationSet.create(
    doc,
    shown.map((each) => flash(each.from, each.to, each.spec.at, now)),
  );
}

export const AgentEditFlash = Extension.create({
  name: "agentEditFlash",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, value) {
            let set = tr.docChanged ? resumed(value.map(tr.mapping, tr.doc), tr.doc) : value;
            if (tr.getMeta(key) === EXPIRE) {
              const cutoff = performance.now() - FLASH_MS;
              set = set.remove(set.find(undefined, undefined, (spec) => spec.at <= cutoff));
            }
            const ranges = agentRanges(tr);
            if (ranges.length === 0) return set;
            const at = performance.now();
            return set.add(
              tr.doc,
              ranges.map(({ from, to }) => flash(from, to, at, at)),
            );
          },
        },
        props: { decorations: (state) => key.getState(state) },
        view(view) {
          let timer: ReturnType<typeof setTimeout> | null = null;
          const clear = () => {
            if (timer === null) return;
            clearTimeout(timer);
            timer = null;
          };
          const arm = (delay: number) => {
            clear();
            timer = setTimeout(() => {
              timer = null;
              if (view.isDestroyed) return;
              // Redrawing the paragraph an IME is composing in breaks the composition.
              if (view.composing) return arm(300);
              view.dispatch(view.state.tr.setMeta(key, EXPIRE).setMeta("addToHistory", false));
            }, delay);
          };
          const reconcile = () => {
            const shown = key.getState(view.state)?.find() ?? [];
            if (shown.length === 0) return clear();
            if (timer !== null) return;
            const earliest = shown.reduce(
              (min, each) => Math.min(min, each.spec.at as number),
              Number.POSITIVE_INFINITY,
            );
            arm(Math.max(0, Math.ceil(earliest + FLASH_MS - performance.now())));
          };
          reconcile();
          return {
            update: reconcile,
            destroy: clear,
          };
        },
      }),
    ];
  },
});
