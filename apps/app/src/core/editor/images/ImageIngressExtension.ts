import { type Editor, Extension } from "@tiptap/core";
import { Plugin, type Transaction } from "@tiptap/pm/state";
import { AttrStep, ReplaceAroundStep, ReplaceStep } from "@tiptap/pm/transform";
import type { DecorationSet } from "@tiptap/pm/view";

import { uploads } from "@/core/uploads/upload-store";

import { resolveAnchorIn } from "../anchors";
import { wikilinkPasteParsePlugins } from "../links/editor";
import { markdownClipboardParser, markdownClipboardSerializer } from "../markdown-paste";
import { startImageImport } from "./image-imports";
import {
  applyIngressMessage,
  carryLanding,
  EMPTY_INGRESS_STATE,
  IMAGE_INGRESS_NAME,
  type ImageIngressMessage,
  type ImageIngressPluginState,
  type ImageIngressStorage,
  imageIngressPluginKey,
  ingressState,
  sendIngressMessage,
} from "./image-ingress-runtime";
import { createImageIngressStore } from "./image-ingress-store";
import { landFinalizedUpload, pasteImageFile } from "./image-uploads";
import {
  imageFileFromClipboard,
  linkExternalPastedImages,
  type PastedImageImport,
  pastedContentRange,
} from "./image-workflow";
import {
  carryPendingImages,
  finishedPendingImages,
  pendingImageDecorations,
  UPLOAD_TOKEN_ATTR,
  uploadTokenOf,
  uploadTokensIn,
} from "./pending-images";

const NO_TOKENS: ReadonlySet<string> = new Set();

type ImageIngressOptions = {
  expectStatusCheck: boolean;
};

function transactionMayAddUploadToken(transaction: Transaction): boolean {
  for (const step of transaction.steps) {
    if (step instanceof AttrStep && step.attr === UPLOAD_TOKEN_ATTR) return true;
    if (step instanceof ReplaceStep || step instanceof ReplaceAroundStep) {
      let found = false;
      step.slice.content.descendants((node) => {
        if (uploadTokenOf(node) !== null) {
          found = true;
          return false;
        }
        return !found;
      });
      if (found) return true;
    }
  }
  return false;
}

function settlePendingImages(editor: Editor): void {
  if (editor.isDestroyed) return;
  const state = ingressState(editor);

  for (const done of finishedPendingImages(state.pending, editor.state)) {
    if (done.kind === "import") done.abort();
    sendIngressMessage(editor, { drop: done.id });
  }

  if (editor.isEditable && state.hasTokens) {
    for (const token of uploadTokensIn(editor.state.doc)) {
      const remote = uploads.remote(token);
      if (remote?.kind === "finalized") landFinalizedUpload(editor, token, remote.documentId);
    }
  }

  if (!state.landing) return;
  const { imports, range } = state.landing;
  sendIngressMessage(editor, { landing: null });
  const at = resolveAnchorIn(editor.state, { ...range, cursors: null });
  if (at) for (const pending of imports) startImageImport(editor, pending, at);
}

export const ImageIngressExtension = Extension.create<ImageIngressOptions>({
  name: IMAGE_INGRESS_NAME,

  addOptions(): ImageIngressOptions {
    return { expectStatusCheck: false };
  },

  addStorage(): ImageIngressStorage {
    return {
      status: createImageIngressStore(),
      host: null,
      holder: crypto.randomUUID(),
      watch: null,
    };
  },

  onDestroy() {
    for (const entry of ingressState(this.editor).pending.values()) {
      if (entry.kind === "upload") uploads.discard(entry.id);
      else entry.abort();
    }
    this.storage.watch?.release();
    this.storage.watch = null;
    this.storage.status.destroy();
    this.storage.host = null;
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    const expectStatusCheck = this.options.expectStatusCheck;
    let pasted: readonly PastedImageImport[] | null = null;
    let settleScheduled = false;

    return [
      new Plugin<ImageIngressPluginState>({
        key: imageIngressPluginKey,

        state: {
          init: (_config, state) => ({
            ...EMPTY_INGRESS_STATE,
            hasTokens: uploadTokensIn(state.doc).size > 0,
          }),
          apply(transaction, current, _oldState, newState) {
            const message = transaction.getMeta(imageIngressPluginKey) as
              | ImageIngressMessage
              | undefined;
            const hasTokens =
              transaction.docChanged &&
              (current.hasTokens || transactionMayAddUploadToken(transaction))
                ? uploadTokensIn(newState.doc).size > 0
                : current.hasTokens;
            const carried: ImageIngressPluginState = {
              pending: carryPendingImages(current.pending, transaction.mapping),
              landing: carryLanding(current.landing, transaction.mapping),
              hasTokens,
            };
            return message ? applyIngressMessage(carried, message) : carried;
          },
        },

        /**
         * The paste is the only thing that knows where its own content went:
         * the transform runs before the transaction exists, and the selection
         * afterwards says only where the content ended.
         */
        appendTransaction(transactions, _oldState, newState) {
          const imports = pasted;
          pasted = null;
          if (!imports || imports.length === 0) return null;
          const paste = transactions.filter((candidate) => candidate.docChanged).at(-1);
          const range = paste ? pastedContentRange(paste) : null;
          if (!range) return null;
          const transaction = newState.tr.setMeta(imageIngressPluginKey, {
            landing: { imports, range },
          } satisfies ImageIngressMessage);
          transaction.setMeta("addToHistory", false);
          return transaction;
        },

        props: {
          decorations(state): DecorationSet | null {
            const ingress = imageIngressPluginKey.getState(state);
            return ingress
              ? pendingImageDecorations(
                  ingress.pending,
                  state,
                  ingress.pending.size > 0 || ingress.hasTokens,
                  expectStatusCheck,
                )
              : null;
          },

          handlePaste(view, event) {
            if (!view.editable) return false;
            const file = imageFileFromClipboard(event);
            if (!file) return false;
            // A file carries no slice, so no handler behind this one — the
            // table sweep plugin included — could ever answer it. What the
            // paste MEANS is still not decided here: `pasteImageFile` lands a
            // sweep through the sweep module's own replace, a caret inline.
            event.preventDefault();
            pasteImageFile(editor, file);
            return true;
          },

          clipboardTextParser: markdownClipboardParser(undefined, () =>
            wikilinkPasteParsePlugins(editor),
          ),
          clipboardTextSerializer: markdownClipboardSerializer,
          transformPasted: (slice, view) => {
            if (view.dragging) {
              pasted = null;
              return slice;
            }
            const linked = linkExternalPastedImages(slice, view.state.schema);
            pasted = linked.imports.length > 0 ? linked.imports : null;
            return linked.slice;
          },
        },

        /**
         * Read at the end of the task rather than inside the update itself.
         * Two reasons, and they are the same reason: a plugin must not dispatch
         * from its own `update`, and identity can only be read once the Loro
         * binding has finished describing the document this transaction
         * produced (`anchors.ts`).
         */
        view: () => {
          const storage = this.storage;
          storage.watch?.release();
          storage.watch = uploads.watch(storage.holder, () =>
            editor.isDestroyed || !ingressState(editor).hasTokens
              ? NO_TOKENS
              : uploadTokensIn(editor.state.doc),
          );
          let redraw = false;
          const scheduleSettle = () => {
            if (settleScheduled) return;
            settleScheduled = true;
            queueMicrotask(() => {
              settleScheduled = false;
              settlePendingImages(editor);
              if (!redraw || editor.isDestroyed) return;
              redraw = false;
              sendIngressMessage(editor, { redraw: true });
            });
          };
          const unsubscribe = uploads.subscribe((changed) => {
            if (editor.isDestroyed) return;
            const { pending, hasTokens } = ingressState(editor);
            if (!hasTokens && ![...changed].some((id) => pending.has(id))) return;
            redraw = true;
            scheduleSettle();
          });
          return {
            update(view, previous) {
              if (view.state.doc !== previous.doc) storage.watch?.changed();
              const { pending, landing, hasTokens } = ingressState(editor);
              if (pending.size > 0 || landing || hasTokens) scheduleSettle();
            },
            destroy() {
              unsubscribe();
              storage.watch?.release();
              storage.watch = null;
            },
          };
        },
      }),
    ];
  },
});
