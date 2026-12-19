import type { ParagraphOrigin } from "@meridian/contracts/telemetry";
import { parseParagraphOrigin, readBlockOrigin } from "@meridian/document-model";
import { loroSyncKey } from "@meridian/loro-prosemirror";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";
import {
  type DocumentCheck,
  type DocumentCheckSeat,
  documentCheckSource,
} from "@/core/prose-check";
import { type ExtractedBlock, touchedBlocks } from "./extract-blocks";
import {
  attachProseCheckPlugin,
  getProseCheckState,
  syncProseCheckDecorations,
} from "./ProseCheckExtension";
import { useShowInText } from "./useShowInText";

export function readEditorBlockOrigin(
  editor: Editor | null,
  blockId: string,
): { origin: ParagraphOrigin; model?: string } {
  if (!editor || editor.isDestroyed) return { origin: "unknown" };
  const sync = loroSyncKey.getState(editor.state);
  if (!sync) return { origin: "unknown" };
  return parseParagraphOrigin(readBlockOrigin(sync.docs, blockId));
}

const noSubscription = () => () => {};

/** Subscribes to the shared document check snapshot only while `enabled` (this editor owns the check). */
export function useDocumentCheck(enabled: boolean): DocumentCheck {
  return useSyncExternalStore(
    enabled ? documentCheckSource.subscribe : noSubscription,
    documentCheckSource.getSnapshot,
    documentCheckSource.getSnapshot,
  );
}

function firstVisibleBlockId(
  editor: Editor,
  scrollContainer: HTMLElement | null,
  blocks: readonly ExtractedBlock[],
): string | null {
  if (editor.isDestroyed || blocks.length === 0) return null;
  const domRect = editor.view.dom.getBoundingClientRect();
  if (domRect.width === 0 || domRect.height === 0) return null;

  const viewportTop = scrollContainer ? scrollContainer.getBoundingClientRect().top : 0;
  const top = Math.max(viewportTop + 8, domRect.top + 8);
  if (top >= domRect.bottom) return null;

  const at = editor.view.posAtCoords({
    left: domRect.left + domRect.width / 2,
    top,
  });
  if (!at) return null;

  let lo = 0;
  let hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const block = blocks[mid];
    if (block && block.endPos <= at.pos) lo = mid + 1;
    else hi = mid;
  }
  return blocks[lo]?.blockId ?? null;
}

type ProseCheckRuntimeProps = {
  editor: Editor | null;
  scrollRef: RefObject<HTMLElement | null>;
  documentId: string;
  draftId: string | null;
  active: boolean;
  /** False in the Notepad popout. Only the owning editor (`seats.ts`) checks its document. */
  canOwn: boolean;
  /** True only for non-note, non-trashed prose documents with word count visible. */
  eligibleDocument: boolean;
  cleanMode: boolean;
};

/** Headless editor sync: enlists the scheduler seat, attaches the plugin, streams blocks and marks. */
export function ProseCheckRuntime({
  editor,
  scrollRef,
  documentId,
  draftId,
  active,
  canOwn,
  eligibleDocument,
  cleanMode,
}: ProseCheckRuntimeProps) {
  const live = canOwn && active && eligibleDocument && editor !== null && !editor.isDestroyed;
  const [seat, setSeat] = useState<DocumentCheckSeat | null>(null);
  const [showInText] = useShowInText();

  useEffect(() => {
    if (!live) return;
    const next = documentCheckSource.enlist();
    setSeat(next);
    return () => {
      next.release();
      setSeat(null);
    };
  }, [live]);

  const owned = useSyncExternalStore(
    seat ? documentCheckSource.subscribe : noSubscription,
    () => seat !== null && documentCheckSource.getOwner() === seat,
    () => false,
  );
  const viewKey = owned && live ? `${documentId}:${draftId ?? "live"}` : null;
  const documentCheck = useDocumentCheck(Boolean(viewKey));
  const marks = Boolean(viewKey) && showInText && !cleanMode;

  useEffect(() => {
    if (!viewKey || !seat || !editor || editor.isDestroyed) return;
    const detach = attachProseCheckPlugin(editor);
    let editedBlockId: string | null = null;
    const currentBlocks = () => getProseCheckState(editor)?.blocks ?? [];
    const viewportStartBlockId = () =>
      firstVisibleBlockId(editor, scrollRef.current, currentBlocks());
    const originOf = (blockId: string) => readEditorBlockOrigin(editor, blockId);
    const push = () => {
      seat.update({
        viewKey,
        blocks: currentBlocks(),
        editedBlockId,
        viewportStartBlockId,
        originOf,
      });
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      const first = touchedBlocks(transaction).keys().next();
      if (!first.done) editedBlockId = first.value;
      push();
    };
    push();
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
      detach();
    };
  }, [editor, scrollRef, seat, viewKey]);

  useEffect(() => {
    if (!viewKey || !editor || editor.isDestroyed) return;
    syncProseCheckDecorations(editor, {
      marks,
      results: documentCheck.results,
    });
  }, [editor, viewKey, marks, documentCheck.results]);

  return null;
}
