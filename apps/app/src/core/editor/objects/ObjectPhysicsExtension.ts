import { type Editor, Extension, isMacOS } from "@tiptap/core";
import { GapCursor } from "@tiptap/pm/gapcursor";
import {
  type EditorState,
  NodeSelection,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { isBindingReread } from "../anchors";
import { getEditorChrome } from "../chrome/ChromeKernelExtension";
import { selectedSourceBlock } from "../chrome/chrome-context";
import type { KeymapBinding } from "../chrome/keymap";
import { EXTENSION_PRIORITY } from "../extension-priority";
import {
  caretInsideObjectTransaction,
  deleteObjectTransaction,
  documentEndTransaction,
  documentStartTransaction,
  enterCellTransaction,
  gapCursorFits,
  type ObjectAt,
  objectBeside,
  objectSelectionForDOM,
  objectTextSelectionTransaction,
  selectedObject,
  selectObjectTransaction,
  stepBesideObjectTransaction,
  typeAtGapCursorTransaction,
  typeBesideObjectTransaction,
  verticalStepFrom,
} from "./object-selection";
import { EDITOR_OBJECT_TYPES, isEditorObject, objectBody, objectTypeSpec } from "./object-types";
import { pictureCapped } from "./picture-cap";

const OBJECT_PHYSICS_NAME = "meridianObjectPhysics";

export const objectPhysicsPluginKey = new PluginKey(OBJECT_PHYSICS_NAME);

export const SELECTED_OBJECT_CLASS = "meridian-object-selected";
const TYPING_TARGET_CLASS = "meridian-typing-target";
const TYPING_TARGET_KEY = "meridian-typing-target";

function createTypingTarget(): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = TYPING_TARGET_CLASS;
  span.setAttribute("contenteditable", "true");
  span.setAttribute("aria-hidden", "true");
  span.appendChild(document.createElement("br"));
  return span;
}

function typingTarget(state: EditorState): { pos: number; side: -1 | 1 } | null {
  const selected = selectedObject(state);
  if (selected) {
    return objectBody(selected.node) === "block-drag"
      ? { pos: selected.pos + selected.node.nodeSize, side: 1 }
      : null;
  }
  // side: -1 places the typing target ahead of prosemirror-gapcursor's side-0 widget so
  // domFromPos stops between them and isEquivalentPosition cannot fold the caret back into
  // an adjacent table cell when the gap cursor is reached by ArrowDown or ArrowUp.
  if (state.selection instanceof GapCursor) return { pos: state.selection.head, side: -1 };
  return null;
}

function typingTargetWidget(pos: number, side: -1 | 1): Decoration {
  return Decoration.widget(pos, createTypingTarget, {
    side,
    ignoreSelection: true,
    key: TYPING_TARGET_KEY,
  });
}

export function objectSelectedInDecorations(decorations: readonly { spec?: unknown }[]): boolean {
  return decorations.some(
    (decoration) => (decoration.spec as { selectedObject?: unknown } | undefined)?.selectedObject,
  );
}

export type ObjectOpening = "engage" | "created";

export type ObjectEngagement = (target: ObjectAt, opening: ObjectOpening) => void;

type ObjectPhysicsStorage = {
  engagements: Map<string, ObjectEngagement>;
};

declare module "@tiptap/core" {
  interface Storage {
    meridianObjectPhysics: ObjectPhysicsStorage;
  }
}

function physicsStorage(editor: Editor): ObjectPhysicsStorage | null {
  if (editor.isDestroyed) return null;
  return editor.storage[OBJECT_PHYSICS_NAME] ?? null;
}

export function registerObjectEngagement(
  editor: Editor,
  specId: string,
  engagement: ObjectEngagement,
): () => void {
  const storage = physicsStorage(editor);
  if (!storage) return () => {};
  storage.engagements.set(specId, engagement);
  return () => {
    if (storage.engagements.get(specId) === engagement) storage.engagements.delete(specId);
  };
}

export function engageObject(editor: Editor, target: ObjectAt, opening: ObjectOpening): boolean {
  const storage = physicsStorage(editor);
  const spec = objectTypeSpec(target.node);
  if (!storage || spec?.engage !== "surface") return false;
  const engagement = storage.engagements.get(spec.id);
  if (!engagement) return false;
  engagement(target, opening);
  return true;
}

export function registerObjectKeymap(
  editor: Editor,
  specId: string,
  bindings: Readonly<Record<string, KeymapBinding>>,
): () => void {
  const chrome = getEditorChrome(editor);
  if (!chrome) return () => {};

  return chrome.registerKeymap({
    id: `object:${specId}`,
    scope: "object",
    appliesTo: (context) => context.objectSpec === specId,
    bindings,
  });
}

function objectAtDOM(view: EditorView, element: Element): ObjectAt | null {
  let pos: number;
  try {
    pos = view.posAtDOM(element, 0);
  } catch {
    return null;
  }
  if (pos < 0 || pos > view.state.doc.content.size) return null;

  const $pos = view.state.doc.resolve(pos);
  const after = $pos.nodeAfter;
  if (after && isEditorObject(after)) return { node: after, pos: $pos.pos };

  for (let depth = $pos.depth; depth > 0; depth -= 1) {
    const node = $pos.node(depth);
    if (isEditorObject(node)) return { node, pos: $pos.before(depth) };
  }
  return null;
}

function selectObjectUnderPress(view: EditorView, event: MouseEvent): void {
  if (event.button !== 0 || event.defaultPrevented || !view.editable) return;

  const target = event.target;
  if (!(target instanceof Element)) return;
  const opaque = target.closest('[contenteditable="false"]');
  if (!opaque || !view.dom.contains(opaque)) return;

  const found = objectAtDOM(view, opaque);
  if (!found) return;
  if (objectBody(found.node) === "inline-drag") return;
  const transaction = selectObjectTransaction(view.state, found.pos);
  if (!transaction) return;

  // Refusing the default IS the fix: the hunt for an editable position is the
  // browser's default action, and nothing later can take a caret back.
  event.preventDefault();
  view.dispatch(transaction);
  // The refused default would have focused the editor, and every object key
  // and the Esc chain need it focused all the same.
  view.focus();
}

function pasteInsertionEnd(
  transactions: readonly Transaction[],
  pasteIndex: number,
): number | null {
  const paste = transactions[pasteIndex];
  // BlockIdExtension appends a SetBlockIdsStep to the paste transaction in filterTransaction,
  // so the insertion's ReplaceStep is not the last step.
  let end: number | null = null;
  for (let i = paste.steps.length - 1; i >= 0; i -= 1) {
    const step = paste.steps[i];
    if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) continue;
    paste.mapping.maps[i].forEach((_from, _to, _newFrom, newTo) => {
      if (end === null) end = newTo;
    });
    if (end !== null) {
      for (let j = i + 1; j < paste.mapping.maps.length; j += 1) {
        end = paste.mapping.maps[j].map(end, 1);
      }
      break;
    }
  }
  if (end === null) return null;
  for (let t = pasteIndex + 1; t < transactions.length; t += 1) {
    end = transactions[t].mapping.map(end, 1);
  }
  return end;
}

export const ObjectPhysicsExtension = Extension.create({
  name: OBJECT_PHYSICS_NAME,
  priority: EXTENSION_PRIORITY.objectPhysics,

  addStorage(): ObjectPhysicsStorage {
    return { engagements: new Map() };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const { engagements } = this.storage;

    return [
      new Plugin({
        key: objectPhysicsPluginKey,

        appendTransaction(transactions, oldState, newState) {
          // A binding re-read restores a node selection by position alone, so when the
          // selected object goes (undo, a peer, an AI write) it lands on whatever
          // followed, and the next keystroke would replace that text.
          const before = oldState.selection;
          const after = newState.selection;
          if (
            before instanceof NodeSelection &&
            after instanceof NodeSelection &&
            after.node.type !== before.node.type &&
            transactions.some(isBindingReread)
          ) {
            return newState.tr.setSelection(TextSelection.near(after.$from));
          }

          // ProseMirror's paste places the caret with Selection.near(end, 1), which skips a
          // valid gap after a pasted table/block and jumps into the next table's first cell
          // (or back into the pasted table's last cell at doc end). Land on the GapCursor.
          const pasteIndex = transactions.findIndex(
            (tr) => tr.docChanged && (tr.getMeta("paste") || tr.getMeta("uiEvent") === "paste"),
          );
          if (pasteIndex !== -1 && after instanceof TextSelection && after.empty) {
            const end = pasteInsertionEnd(transactions, pasteIndex);
            if (end !== null) {
              const $end = newState.doc.resolve(end);
              if ($end.nodeBefore !== null && gapCursorFits($end)) {
                return newState.tr.setSelection(new GapCursor($end)).scrollIntoView();
              }
            }
          }

          return null;
        },

        /** Registration rides the view's lifetime rather than TipTap's `create` event, which is emitted a macrotask late — long enough for a first keystroke to miss it. */
        view(editorView) {
          const chrome = getEditorChrome(editor);
          const releases = [
            chrome?.registerKeymap({
              id: "object-extend-selection",
              scope: "object",
              appliesTo: (context) =>
                EDITOR_OBJECT_TYPES.some(
                  (spec) => spec.id === context.objectSpec && spec.body === "inline-drag",
                ),
              bindings: objectSelectionExtensionBindings(),
            }),
            chrome?.registerKeymap({
              id: "object-native-extend-selection",
              scope: "object",
              route: "native",
              appliesTo: (context) =>
                EDITOR_OBJECT_TYPES.some(
                  (spec) => spec.id === context.objectSpec && spec.body === "text",
                ),
              bindings: objectSelectionExtensionBindings(),
            }),
            chrome?.registerKeymap({
              id: "object-walk",
              scope: "block",
              bindings: {
                ArrowRight: (state, dispatch) => walk(state, dispatch, 1),
                ArrowDown: (state, dispatch, view) => walk(state, dispatch, 1, view),
                ArrowLeft: (state, dispatch) => walk(state, dispatch, -1),
                ArrowUp: (state, dispatch, view) => walk(state, dispatch, -1, view),
              },
            }),
            chrome?.registerKeymap({
              id: "object-document-edges",
              scope: "document",
              bindings: {
                "Mod-Home": toDocumentStart,
                "Mod-End": toDocumentEnd,
                ...(isMacOS()
                  ? { "Mod-ArrowUp": toDocumentStart, "Mod-ArrowDown": toDocumentEnd }
                  : {}),
              },
            }),
            chrome?.registerKeymap({
              id: "object-remove",
              scope: "object",
              bindings: { Delete: removeSelected, Backspace: removeSelected },
            }),
            chrome?.registerKeymap({
              id: "object-engage",
              scope: "block",
              appliesTo: (context) =>
                context.owner === "object" || context.owner === "source-block",
              bindings: { Enter: (state, dispatch) => engage(editor, state, dispatch) },
            }),
          ];

          const onMouseDown = (event: MouseEvent) => selectObjectUnderPress(editorView, event);
          editorView.dom.addEventListener("mousedown", onMouseDown);

          return {
            destroy() {
              editorView.dom.removeEventListener("mousedown", onMouseDown);
              for (const release of releases) release?.();
              engagements.clear();
            },
          };
        },

        props: {
          decorations(state) {
            const decorations: Decoration[] = [];
            const range = selectedObjectRange(state);
            if (range) {
              decorations.push(
                Decoration.node(
                  range.from,
                  range.to,
                  { class: SELECTED_OBJECT_CLASS },
                  { selectedObject: true },
                ),
              );
            }
            if (editor.isEditable) {
              const target = typingTarget(state);
              if (target) decorations.push(typingTargetWidget(target.pos, target.side));
            }
            return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null;
          },

          // Chromium adopts a nonempty native range before compositionstart.
          // Keep object selection in the model, but give native input a caret.
          selectionForDOM: (view) => (view.editable ? objectSelectionForDOM(view.state) : null),

          handleTextInput(view, _from, _to, text) {
            const selected = selectedObject(view.state);
            if (!selected) return false;
            const transaction = typeBesideObjectTransaction(view.state, selected.pos);
            if (!transaction) return false;
            view.dispatch(transaction.insertText(text));
            return true;
          },

          handleClickOn(view, _pos, node, nodePos, event, direct) {
            if (!direct || !isEditorObject(node)) return false;
            const transaction = selectObjectTransaction(view.state, nodePos);
            if (!transaction) return false;
            view.dispatch(transaction);
            view.focus();
            if (objectTypeSpec(node)?.clickEngages?.(event.target)) {
              engage(editor, view.state, view.dispatch.bind(view));
            }
            return true;
          },

          handleDOMEvents: {
            mousedown(view, event) {
              if (!view.editable || !event.shiftKey || event.button !== 0 || event.defaultPrevented)
                return false;
              if (!selectedObject(view.state)?.node.isInline) return false;
              const at = view.posAtCoords({ left: event.clientX, top: event.clientY });
              if (!at) return false;
              const transaction = objectTextSelectionTransaction(
                view.state,
                at.pos < view.state.selection.from ? -1 : 1,
              );
              // Run before PM starts delaying native selection updates for a drag.
              if (transaction) view.dispatch(transaction);
              return false;
            },

            beforeinput(view, event) {
              if (
                !view.editable ||
                !event.cancelable ||
                event.inputType !== "insertText" ||
                event.data === null ||
                event.isComposing ||
                view.composing ||
                /[\r\n]/.test(event.data) ||
                view.state.selection instanceof TextSelection
              )
                return false;

              // Native text input can have no keypress, which is where PM normally
              // routes a non-text selection through the text-input handlers. Left to
              // the browser, text for a selected object or gap cursor would land in
              // a view-only target (never read back) or a projected caret instead of
              // going through the model.
              const { from, to } = view.state.selection;
              const text = event.data;
              const insert = () => view.state.tr.insertText(text).scrollIntoView();
              if (
                !view.someProp("handleTextInput", (handler) =>
                  handler(view, from, to, text, insert),
                )
              )
                view.dispatch(insert());
              event.preventDefault();
              return true;
            },

            compositionstart(view) {
              if (!view.editable) return false;
              const selected = selectedObject(view.state);
              const transaction = selected
                ? typeBesideObjectTransaction(view.state, selected.pos)
                : typeAtGapCursorTransaction(view.state);
              // PM's compositionstart deletes a selected block (or a table's cells), and
              // prosemirror-gapcursor's beforeinput hack runs too late for composition.
              // Establish the typing destination before PM's compositionstart runs.
              if (transaction) view.dispatch(transaction);
              return false;
            },

            mouseover(_view, event) {
              if (event.target instanceof HTMLImageElement) {
                event.target.style.cursor = pictureCapped(event.target) ? "zoom-in" : "";
              }
              return false;
            },
          },

          handleDoubleClickOn(view, _pos, node, nodePos, _event, direct) {
            if (!direct || !isEditorObject(node)) return false;
            const selected = selectObjectTransaction(view.state, nodePos);
            if (!selected) return false;
            view.dispatch(selected);
            return engage(editor, view.state, view.dispatch.bind(view));
          },
        },
      }),
    ];
  },
});

function engageSourceBlock(
  state: Parameters<KeymapBinding>[0],
  dispatch: Parameters<KeymapBinding>[1],
): boolean {
  const fence = selectedSourceBlock(state);
  if (!fence) return false;

  const inside = TextSelection.near(state.doc.resolve(fence.pos + 1), 1);
  dispatch?.(state.tr.setSelection(inside).scrollIntoView());
  return true;
}

function reportMissingEngagement(specId: string): void {
  if (!import.meta.env?.DEV || warnedMissingEngagement.has(specId)) return;
  warnedMissingEngagement.add(specId);
  console.warn(
    `[editor] "${specId}" is registered with engage: "surface", but no lane called registerObjectEngagement — Enter on it does nothing.`,
  );
}

function selectedObjectRange(
  state: Parameters<KeymapBinding>[0],
): { from: number; to: number } | null {
  const object = selectedObject(state);
  if (object) return { from: object.pos, to: object.pos + object.node.nodeSize };
  const { selection } = state;
  // An inline piece (a link pill) is selected like the words around it, not ringed.
  if (!(selection instanceof NodeSelection) || selection.node.isInline) return null;
  return { from: selection.from, to: selection.to };
}

function objectSelectionExtensionBindings(): Record<string, KeymapBinding> {
  const mac = isMacOS();
  const nativeSelectionKeys = {
    ArrowLeft: -1,
    ArrowUp: -1,
    Home: -1,
    PageUp: -1,
    ArrowRight: 1,
    ArrowDown: 1,
    End: 1,
    PageDown: 1,
  } satisfies Record<string, 1 | -1>;
  const bindings = Object.fromEntries(
    (mac ? ["", "Mod-", "Alt-", "Ctrl-"] : ["", "Mod-"]).flatMap((modifier) =>
      Object.entries(nativeSelectionKeys)
        .filter(([key]) => modifier === "" || (key !== "PageUp" && key !== "PageDown"))
        .map(([key, direction]) => [
          `${modifier}Shift-${key}`,
          prepareObjectSelectionExtension(direction),
        ]),
    ),
  );
  if (mac) {
    // macOS text controls also expose Emacs-style selection gestures.
    for (const [key, direction] of Object.entries({
      a: -1,
      b: -1,
      p: -1,
      e: 1,
      f: 1,
      n: 1,
    } satisfies Record<string, 1 | -1>)) {
      bindings[`Ctrl-Shift-${key}`] = prepareObjectSelectionExtension(direction);
    }
  }
  return bindings;
}

function prepareObjectSelectionExtension(direction: 1 | -1): KeymapBinding {
  return (state, dispatch) => {
    const transaction = objectTextSelectionTransaction(state, direction);
    if (transaction) dispatch?.(transaction);
    // The browser extends this model range, not the native typing caret.
    return false;
  };
}

const removeSelected: KeymapBinding = (state, dispatch) => {
  const selected = selectedObject(state);
  if (!selected) return false;
  return dispatchIfAny(deleteObjectTransaction(state, selected.pos), dispatch);
};

const toDocumentStart: KeymapBinding = (state, dispatch) =>
  dispatchIfAny(documentStartTransaction(state), dispatch);
const toDocumentEnd: KeymapBinding = (state, dispatch) =>
  dispatchIfAny(documentEndTransaction(state), dispatch);

function dispatchIfAny(
  transaction: Transaction | null,
  dispatch: Parameters<KeymapBinding>[1],
): boolean {
  if (!transaction) return false;
  dispatch?.(transaction);
  return true;
}

function walk(
  state: Parameters<KeymapBinding>[0],
  dispatch: Parameters<KeymapBinding>[1],
  direction: 1 | -1,
  lines?: EditorView,
): boolean {
  const selected = selectedObject(state);
  if (selected) {
    const step = lines ? verticalStepFrom(state, selected, direction) : { beside: selected };
    if ("into" in step) {
      return dispatchIfAny(enterCellTransaction(state, step.into, direction), dispatch);
    }
    const { beside } = step;
    return dispatchIfAny(stepBesideObjectTransaction(state, beside.pos, direction), dispatch);
  }

  const inText = state.selection.$head.parent.isTextblock;
  const beside = objectBeside(
    state,
    direction,
    lines && {
      atEdge: inText
        ? () => lines.endOfTextblock(direction === 1 ? "down" : "up", state)
        : undefined,
    },
  );
  if (!beside) return false;
  return dispatchIfAny(selectObjectTransaction(state, beside.pos), dispatch);
}

const warnedMissingEngagement = new Set<string>();

function engage(
  editor: Editor,
  state: Parameters<KeymapBinding>[0],
  dispatch: Parameters<KeymapBinding>[1],
): boolean {
  const selected = selectedObject(state);
  if (!selected) return engageSourceBlock(state, dispatch);

  const spec = objectTypeSpec(selected.node);
  if (!spec) return false;

  if (spec.engage === "surface") {
    if (!engageObject(editor, selected, "engage")) reportMissingEngagement(spec.id);
    return true;
  }

  if (spec.engage === "caret-inside") {
    const transaction = caretInsideObjectTransaction(state, selected.pos);
    if (transaction) dispatch?.(transaction);
  }

  return true;
}
