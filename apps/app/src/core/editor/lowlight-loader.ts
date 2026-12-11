import type { Filetype } from "@meridian/contracts/protocol";
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { createLowlight } from "lowlight";

export const lowlight = createLowlight();

/**
 * The lowlight grammar a filetype paints with, where its name differs: lowlight's `shell` is a
 * terminal session (`#` is a prompt), and CSV has no grammar, so it would be detected as code.
 */
const GRAMMAR_FOR_FILETYPE: Partial<Record<Filetype, string>> = {
  shell: "bash",
  csv: "plaintext",
};

let commonLoaded = false;
let commonPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function ensureLowlightCommon(): Promise<void> {
  if (commonLoaded) return Promise.resolve();
  commonPromise ??= import("./lowlight-common").then(
    ({ common }) => {
      lowlight.register(common);
      commonLoaded = true;
      for (const listener of [...listeners]) listener();
      listeners.clear();
    },
    (error) => {
      commonPromise = null;
      throw error;
    },
  );
  return commonPromise;
}

export function lowlightAs(filetype: Filetype | undefined): typeof lowlight {
  const grammar = filetype && (GRAMMAR_FOR_FILETYPE[filetype] ?? filetype);
  if (!grammar) return lowlight;
  const paint = (value: string) =>
    lowlight.registered(grammar)
      ? lowlight.highlight(grammar, value)
      : { type: "root" as const, children: [{ type: "text" as const, value }] };
  return { ...lowlight, highlight: (_language, value) => paint(value), highlightAuto: paint };
}

type HastNode = {
  type?: string;
  value?: string;
  properties?: { className?: string[] };
  children?: HastNode[];
};

function collectDecorations(
  doc: PMNode,
  activeLowlight: typeof lowlight,
  defaultLanguage: string | null,
): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "code_block") return;
    let from = pos + 1;
    const language = (node.attrs.language as string | null | undefined) || defaultLanguage;
    const tree =
      language && activeLowlight.registered(language)
        ? activeLowlight.highlight(language, node.textContent)
        : activeLowlight.highlightAuto(node.textContent);
    const walk = (nodes: readonly HastNode[], classes: string[]) => {
      for (const child of nodes) {
        const nextClasses = child.properties?.className
          ? [...classes, ...child.properties.className]
          : classes;
        if (child.children) {
          walk(child.children, nextClasses);
        } else if (typeof child.value === "string") {
          const to = from + child.value.length;
          if (nextClasses.length > 0 && to > from) {
            decorations.push(Decoration.inline(from, to, { class: nextClasses.join(" ") }));
          }
          from = to;
        }
      }
    };
    walk((tree as HastNode).children ?? [], []);
  });
  return DecorationSet.create(doc, decorations);
}

function docHasCodeBlock(doc: PMNode): boolean {
  let found = false;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === "code_block") {
      found = true;
      return false;
    }
    return undefined;
  });
  return found;
}

const LOWLIGHT_LOADED_KEY = new PluginKey<DecorationSet>("lowlight-on-demand");

/**
 * Loads lowlight's `common` grammars on demand the first time a document actually contains
 * a `code_block`, then paints initial decorations without mutating the document.
 */
export function createLowlightOnDemandExtension(
  activeLowlight: typeof lowlight,
  defaultLanguage: string | null = null,
) {
  return Extension.create({
    name: "lowlightOnDemand",
    addProseMirrorPlugins() {
      return [
        new Plugin<DecorationSet>({
          key: LOWLIGHT_LOADED_KEY,
          state: {
            init: () => DecorationSet.empty,
            apply(tr, value) {
              if (tr.getMeta(LOWLIGHT_LOADED_KEY)) {
                return collectDecorations(tr.doc, activeLowlight, defaultLanguage);
              }
              // Once the document changes, CodeBlockLowlight recomputes its own decorations.
              if (tr.docChanged) return DecorationSet.empty;
              return value;
            },
          },
          props: {
            decorations(state) {
              return LOWLIGHT_LOADED_KEY.getState(state);
            },
          },
          view(view) {
            let destroyed = false;
            const onLoaded = () => {
              if (destroyed) return;
              if (!docHasCodeBlock(view.state.doc)) return;
              view.dispatch(
                view.state.tr.setMeta(LOWLIGHT_LOADED_KEY, true).setMeta("addToHistory", false),
              );
            };
            const maybeLoad = (doc: PMNode) => {
              if (commonLoaded || !docHasCodeBlock(doc)) return;
              listeners.add(onLoaded);
              void ensureLowlightCommon().catch(() => {});
            };
            maybeLoad(view.state.doc);
            return {
              update(nextView, prevState) {
                if (nextView.state.doc !== prevState.doc) maybeLoad(nextView.state.doc);
              },
              destroy() {
                destroyed = true;
                listeners.delete(onLoaded);
              },
            };
          },
        }),
      ];
    },
  });
}
