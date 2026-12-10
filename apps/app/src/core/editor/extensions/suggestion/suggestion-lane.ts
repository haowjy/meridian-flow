/**
 * One mechanism for every menu the writer types underneath, reading a spec.
 *
 * `/` and `@` are the same machine with different envelopes: a plugin key, a
 * driver in extension storage, one `@tiptap/suggestion` plugin, arrow keys
 * registered against the chrome kernel, and a plugin view that closes the menu
 * when the host's catalog is withdrawn. None of that is where the lanes differ,
 * and all of it is where the failures live — first-keystroke keymap timing,
 * catalog withdrawal, dismissal, plugin lifetime. So it exists once here, and a
 * lane declares only its own answers: what opens it, where it may open, what
 * matched, how the rows read, and what a choice writes.
 *
 * A lane is one call to `createSuggestionLane`. Adding a trigger adds a spec,
 * the same way adding a closer adds a row to
 * [`../auto-pair/auto-pairs.ts`](../auto-pair/auto-pairs.ts) and adding a
 * selectable object adds a row to
 * [`../../objects/object-types.ts`](../../objects/object-types.ts).
 *
 * Two rules this enforces for every lane at once:
 *
 * - **The host owns Escape.** The lane registers dismissal beside its ordinary
 *   bindings, so editor Chrome and Composer place dismissal in their own
 *   arbitration order. Escape always closes.
 * - **A closed menu opens only on the writer's own edit.** `shouldShow` keeps
 *   chapter load, selection restores, remote sync, undo/redo, and paste/drop/cut
 *   from popping a menu open over an unfinished trigger, while keeping an
 *   already-open menu alive across a collaborator's edits.
 *
 * One thing it inherits rather than decides: a dismissal stays dismissed. The
 * suggestion plugin maps the dismissed range forward, so a second trigger typed
 * against a dismissed one is the same trigger — the menu comes back when the
 * trigger text is deleted, not when it is repeated.
 */

import { loroSyncKey, REMOTE_META } from "@meridian/loro-prosemirror";
import { type Editor, Extension, type Range } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import Suggestion, { exitSuggestion, type SuggestionProps } from "@tiptap/suggestion";

import {
  createDefaultSuggestionDriver,
  type SuggestionChoiceAction,
  type SuggestionDriver,
  type SuggestionDriverFrame,
  type SuggestionHost,
  type SuggestionHostLease,
  type SuggestionKeyBindings,
  type SuggestionMenu,
  type SuggestionMenuModel,
} from "@/core/completion";

export type SuggestionLaneOptions<TCatalog> = {
  catalog: () => TCatalog | null;
  suggestionHost: (editor: Editor) => SuggestionHost | null;
};

export type SuggestionLaneDriverRuntime<TCatalog, TCandidate, TRow, TMeta> = {
  editor: Editor;
  catalog: () => TCatalog | null;
  defaultProject: (
    frame: SuggestionDriverFrame<TCandidate>,
  ) => SuggestionMenuModel<TRow, TMeta> | null;
};
export type SuggestionLaneDriverFactory<TCatalog, TCandidate, TRow, TMeta> = (
  runtime: SuggestionLaneDriverRuntime<TCatalog, TCandidate, TRow, TMeta>,
) => SuggestionDriver<TCandidate, TRow, TMeta>;
export const defaultSuggestionLaneDriver = <TCatalog, TCandidate, TRow, TMeta>(
  runtime: SuggestionLaneDriverRuntime<TCatalog, TCandidate, TRow, TMeta>,
) => createDefaultSuggestionDriver({ project: runtime.defaultProject });

export type SuggestionLaneSpec<TCatalog, TCandidate, TRow = TCandidate, TMeta = null> = {
  name: string;
  char: string;
  allowSpaces?: boolean;
  keymapId: string;
  label: (catalog: TCatalog) => string;
  allows: (doc: PMNode, from: number) => boolean;
  items: (catalog: TCatalog, query: string) => readonly TCandidate[];
  rowId: (entry: TRow) => string;
  meta?: (catalog: TCatalog) => TMeta;
  choose: (input: {
    editor: Editor;
    catalog: TCatalog;
    range: Range;
    entry: TRow;
    action: SuggestionChoiceAction;
  }) => void;
  driver: SuggestionLaneDriverFactory<TCatalog, TCandidate, TRow, TMeta>;
  keyBindings?: (menu: SuggestionMenu<TRow, TMeta>) => SuggestionKeyBindings;
};

export type SuggestionLane<TCatalog, TEntry, TMeta = null> = {
  extension: Extension<SuggestionLaneOptions<TCatalog>>;
  getMenu: (editor: Editor | null | undefined) => SuggestionMenu<TEntry, TMeta> | null;
};

function rootTransaction(tr: Transaction): Transaction {
  let current = tr;
  const seen = new Set<Transaction>();
  while (!seen.has(current)) {
    seen.add(current);
    const parent = current.getMeta("appendedTransaction") as Transaction | undefined;
    if (!parent) break;
    current = parent;
  }
  return current;
}

function isWriterEdit(tr: Transaction): boolean {
  const origin = rootTransaction(tr);
  if (!origin.docChanged) return false;
  if (origin.getMeta(loroSyncKey) === REMOTE_META) return false;
  if (origin.getMeta("addToHistory") === false) return false;
  if (origin.getMeta("history$")) return false;
  const uiEvent = origin.getMeta("uiEvent");
  return uiEvent !== "paste" && uiEvent !== "drop" && uiEvent !== "cut";
}

export function createSuggestionLane<TCatalog, TCandidate, TRow = TCandidate, TMeta = null>(
  spec: SuggestionLaneSpec<TCatalog, TCandidate, TRow, TMeta>,
): SuggestionLane<TCatalog, TRow, TMeta> {
  const pluginKey = new PluginKey(spec.name);
  const catalogFencePluginKey = new PluginKey(`${spec.name}CatalogFence`);

  type LaneStorage = { driver: SuggestionDriver<TCandidate, TRow, TMeta> | null };

  const extension = Extension.create<SuggestionLaneOptions<TCatalog>, LaneStorage>({
    name: spec.name,
    addOptions() {
      return { catalog: () => null, suggestionHost: () => null };
    },
    addStorage(): LaneStorage {
      return { driver: null };
    },
    addProseMirrorPlugins() {
      const editor = this.editor;
      const options = this.options;
      const catalog = options.catalog;
      const defaultProject = (
        frame: SuggestionDriverFrame<TCandidate>,
      ): SuggestionMenuModel<TRow, TMeta> | null => {
        const current = catalog();
        if (!current) return null;
        const entries = spec.items(current, frame.query) as unknown as readonly TRow[];
        return {
          rows: entries,
          rowId: spec.rowId,
          label: spec.label(current),
          meta: (spec.meta?.(current) ?? null) as TMeta,
          choose: (entry, action) => {
            const live = catalog();
            if (live)
              spec.choose({ editor, catalog: live, range: frame.triggerRange, entry, action });
          },
        };
      };
      const driver = spec.driver({ editor, catalog, defaultProject });
      this.storage.driver = driver;
      const frameFrom = (
        props: SuggestionProps<TCandidate, TRow>,
      ): SuggestionDriverFrame<TCandidate> => ({
        query: props.query,
        text: props.text,
        triggerRange: props.range,
        candidates: props.items,
        anchorRect: props.clientRect ?? (() => null),
        requestExit: () => exitSuggestion(editor.view, pluginKey),
      });
      // Captured in `allow` immediately before `shouldShow` runs in the same apply step;
      // reading `editor.state` inside `shouldShow` is stale during `appendTransaction`.
      let wasActive = false;
      return [
        Suggestion<TCandidate, TRow>({
          editor,
          pluginKey,
          char: spec.char,
          allowSpaces: spec.allowSpaces ?? false,
          startOfLine: false,
          allowedPrefixes: null,
          // All lanes compute items synchronously; disabling the async fetch avoids double onUpdate per keystroke.
          minQueryLength: Number.POSITIVE_INFINITY,
          allow: ({ state, range, isActive }) => {
            wasActive = Boolean(isActive);
            return options.catalog() !== null && spec.allows(state.doc, range.from);
          },
          shouldShow: ({ transaction }) => wasActive || isWriterEdit(transaction),
          command: () => {},
          render: () => {
            let hostLease: SuggestionHostLease | null = null;
            return {
              onStart(props) {
                hostLease?.release();
                hostLease =
                  options.suggestionHost(editor)?.register({
                    id: spec.keymapId,
                    bindings: spec.keyBindings?.(driver.menu) ?? {
                      ArrowDown: () => driver.menu.move(1),
                      ArrowUp: () => driver.menu.move(-1),
                      Enter: () => driver.menu.chooseActive("enter"),
                    },
                    retreat: { dismiss: () => driver.menu.dismiss() },
                  }) ?? null;
                driver.start(frameFrom(props));
              },
              onUpdate: (props) => driver.update(frameFrom(props)),
              onExit() {
                hostLease?.release();
                hostLease = null;
                driver.exit();
              },
            };
          },
        }),
        new Plugin({
          key: catalogFencePluginKey,
          view: (view) => ({
            update() {
              if (pluginKey.getState(view.state)?.active && options.catalog() === null)
                exitSuggestion(view, pluginKey);
            },
          }),
        }),
      ];
    },
  });

  const getMenu = (editor: Editor | null | undefined): SuggestionMenu<TRow, TMeta> | null => {
    if (!editor || editor.isDestroyed) return null;
    const storage = editor.storage as unknown as Record<string, LaneStorage | undefined>;
    return storage[spec.name]?.driver?.menu ?? null;
  };

  return { extension, getMenu };
}
