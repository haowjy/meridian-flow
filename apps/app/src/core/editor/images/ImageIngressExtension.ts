import { type Editor, Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";

import { uploads } from "@/core/uploads/upload-store";

import { resolveAnchorIn } from "../anchors";
import { wikilinkPasteParsePlugins } from "../links";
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
  imageIngressStorage,
  ingressState,
  pruneRemoteStatus,
  sendIngressMessage,
} from "./image-ingress-runtime";
import { createImageIngressStore } from "./image-ingress-store";
import { pasteImageFile } from "./image-uploads";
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
  uploadTokensIn,
} from "./pending-images";

function settlePendingImages(editor: Editor): void {
  if (editor.isDestroyed) return;
  const state = ingressState(editor);

  for (const done of finishedPendingImages(state.pending, editor.state)) {
    if (done.kind === "import") done.abort();
    sendIngressMessage(editor, { drop: done.id });
  }

  if (!state.landing) return;
  const { imports, range } = state.landing;
  sendIngressMessage(editor, { landing: null });
  const at = resolveAnchorIn(editor.state, { ...range, cursors: null });
  if (at) for (const pending of imports) startImageImport(editor, pending, at);
}
const MISSING_GRACE_MS = 2_000;
const STATUS_ERROR_RETRY_MS = 5_000;

export const ImageIngressExtension = Extension.create({
  name: IMAGE_INGRESS_NAME,

  addStorage(): ImageIngressStorage {
    return {
      status: createImageIngressStore(),
      host: null,
      holder: crypto.randomUUID(),
      watch: null,
    };
  },

  onCreate() {
    const { editor, storage } = this;
    storage.watch = uploads.watch(storage.holder, () =>
      editor.isDestroyed ? new Set() : uploadTokensIn(editor.state.doc),
    );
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
    let pasted: readonly PastedImageImport[] | null = null;
    let settleScheduled = false;

    return [
      new Plugin<ImageIngressPluginState>({
        key: imageIngressPluginKey,

        state: {
          init: (_config, state) => ({
            ...EMPTY_INGRESS_STATE,
            tokens: uploadTokensIn(state.doc),
          }),
          apply(transaction, current, _oldState, newState) {
            const message = transaction.getMeta(imageIngressPluginKey) as
              | ImageIngressMessage
              | undefined;
            const tokens = transaction.docChanged ? uploadTokensIn(newState.doc) : current.tokens;
            const carried: ImageIngressPluginState = {
              pending: carryPendingImages(current.pending, transaction.mapping),
              landing: carryLanding(current.landing, transaction.mapping),
              tokens,
              remoteStatus: transaction.docChanged
                ? pruneRemoteStatus(current.remoteStatus, tokens)
                : current.remoteStatus,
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
                  ingress.remoteStatus,
                  state,
                  ingress.pending.size > 0 || ingress.tokens.size > 0,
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
          let redraw = false;
          const remoteChecks = new Map<
            string,
            { controller: AbortController; timer: ReturnType<typeof setTimeout> | null }
          >();

          const stopRemoteCheck = (token: string) => {
            const active = remoteChecks.get(token);
            if (!active) return;
            remoteChecks.delete(token);
            if (active.timer !== null) clearTimeout(active.timer);
            active.controller.abort();
          };

          const runRemoteCheck = (token: string, attempt: number) => {
            if (editor.isDestroyed) return;
            const checkStatus = imageIngressStorage(editor)?.host?.checkStatus;
            if (!checkStatus) {
              stopRemoteCheck(token);
              return;
            }
            const controller = new AbortController();
            const entry = { controller, timer: null as ReturnType<typeof setTimeout> | null };
            remoteChecks.set(token, entry);

            void checkStatus({ id: token, signal: controller.signal })
              .then((answer) => {
                if (editor.isDestroyed || remoteChecks.get(token) !== entry) return;
                if (answer.state === "uploading") {
                  remoteChecks.delete(token);
                  sendIngressMessage(editor, {
                    remote: { id: token, status: { kind: "uploading" } },
                  });
                  return;
                }
                if (answer.state === "finalized") {
                  remoteChecks.delete(token);
                  sendIngressMessage(editor, {
                    remote: {
                      id: token,
                      status: { kind: "finalized", documentId: answer.documentId },
                    },
                  });
                  return;
                }
                if (answer.state === "expired" || attempt >= 1) {
                  remoteChecks.delete(token);
                  sendIngressMessage(editor, {
                    remote: { id: token, status: { kind: "abandoned" } },
                  });
                  return;
                }
                // A freshly inserted slot can arrive before the sender's start request creates
                // the intake row. Re-check once after a brief grace window before declaring it gone.
                entry.timer = setTimeout(() => {
                  if (remoteChecks.get(token) === entry) runRemoteCheck(token, attempt + 1);
                }, MISSING_GRACE_MS);
              })
              .catch(() => {
                if (editor.isDestroyed || remoteChecks.get(token) !== entry) return;
                if (controller.signal.aborted) return;
                entry.timer = setTimeout(() => {
                  if (remoteChecks.get(token) === entry) runRemoteCheck(token, 0);
                }, STATUS_ERROR_RETRY_MS);
              });
          };

          const syncRemoteChecks = () => {
            if (editor.isDestroyed) return;
            const { pending, tokens, remoteStatus } = ingressState(editor);
            for (const token of [...remoteChecks.keys()]) {
              if (
                !tokens.has(token) ||
                pending.has(token) ||
                uploads.peerSending(token) !== undefined ||
                remoteStatus.has(token)
              ) {
                stopRemoteCheck(token);
              }
            }
            if (!imageIngressStorage(editor)?.host?.checkStatus) return;
            for (const token of tokens) {
              if (
                pending.has(token) ||
                uploads.peerSending(token) !== undefined ||
                remoteStatus.has(token) ||
                remoteChecks.has(token)
              ) {
                continue;
              }
              runRemoteCheck(token, 0);
            }
          };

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
            const { pending } = ingressState(editor);
            if (![...changed].some((id) => pending.has(id))) return;
            redraw = true;
            scheduleSettle();
          });
          syncRemoteChecks();
          return {
            update(view, previous) {
              if (view.state.doc !== previous.doc) imageIngressStorage(editor)?.watch?.changed();
              const { pending, landing } = ingressState(editor);
              if (pending.size > 0 || landing) scheduleSettle();
              syncRemoteChecks();
            },
            destroy() {
              unsubscribe();
              for (const token of [...remoteChecks.keys()]) stopRemoteCheck(token);
            },
          };
        },
      }),
    ];
  },
});
