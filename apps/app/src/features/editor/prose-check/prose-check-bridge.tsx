import type { ReferenceNodeInput } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type DocumentCheck,
  type DocumentCheckSeat,
  documentCheckSource,
  formatPreliminaryCheckTurn,
  type PreliminaryCheckParagraph,
} from "@/core/prose-check";
import { documentDisplayName } from "@/features/chat/document-display-name";
import { useStageInChat } from "@/features/chat/stage-in-chat";
import { type ExtractedBlock, extractEligibleBlocks, touchedBlocks } from "./extract-blocks";
import { attachProseCheckPlugin, type FindingRef } from "./ProseCheckExtension";

const noSubscription = () => () => {};

type ProseCheckBridge = {
  blocksRef: { current: readonly ExtractedBlock[] };
  getViewKey: () => string | null;
  setViewKey: (next: string | null) => void;
  subscribeViewKey: (listener: () => void) => () => void;
  openFindingCard: (ref: FindingRef) => void;
  registerOpenCard: (handler: (ref: FindingRef) => void) => () => void;
};

function createProseCheckBridge(): ProseCheckBridge {
  let viewKey: string | null = null;
  const listeners = new Set<() => void>();
  let openCardHandler: ((ref: FindingRef) => void) | null = null;
  return {
    blocksRef: { current: [] },
    getViewKey: () => viewKey,
    setViewKey: (next) => {
      if (viewKey === next) return;
      viewKey = next;
      for (const listener of listeners) listener();
    },
    subscribeViewKey: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    openFindingCard: (ref) => openCardHandler?.(ref),
    registerOpenCard: (handler) => {
      openCardHandler = handler;
      return () => {
        if (openCardHandler === handler) openCardHandler = null;
      };
    },
  };
}

const ProseCheckContext = createContext<ProseCheckBridge | null>(null);

/** Stable per-editor bridge so prose-check UI state never lives in `ActiveSessionEditorView`. */
export function ProseCheckProvider({ children }: { children: ReactNode }) {
  const bridgeRef = useRef<ProseCheckBridge | null>(null);
  bridgeRef.current ??= createProseCheckBridge();
  return (
    <ProseCheckContext.Provider value={bridgeRef.current}>{children}</ProseCheckContext.Provider>
  );
}

export function useProseCheckBridge(): ProseCheckBridge {
  const bridge = useContext(ProseCheckContext);
  if (!bridge) throw new Error("ProseCheckProvider missing");
  return bridge;
}

export function useProseCheckViewKey(): string | null {
  const bridge = useProseCheckBridge();
  return useSyncExternalStore(bridge.subscribeViewKey, bridge.getViewKey, () => null);
}

export function useDocumentCheck(viewKey: string | null): DocumentCheck {
  return useSyncExternalStore(
    viewKey ? documentCheckSource.subscribe : noSubscription,
    documentCheckSource.getSnapshot,
    documentCheckSource.getSnapshot,
  );
}

export function useStageFindings(
  projectId: string | null,
  documentId: string,
  holderUri: string | null,
) {
  const documentTitle = useMemo(
    () => (holderUri ? documentDisplayName(holderUri) : "this document"),
    [holderUri],
  );
  const stageInChat = useStageInChat(projectId);
  return useCallback(
    (paragraphs: readonly PreliminaryCheckParagraph[]) => {
      if (paragraphs.length === 0 || !holderUri) return;
      const folded = formatPreliminaryCheckTurn({ documentTitle, paragraphs });
      const reference: ReferenceNodeInput = {
        kind: "document",
        documentId,
        uri: holderUri,
        label: documentTitle,
      };
      stageInChat({ reference, folded });
    },
    [documentId, documentTitle, holderUri, stageInChat],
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
    if (blocks[mid]!.endPos <= at.pos) lo = mid + 1;
    else hi = mid;
  }
  return lo < blocks.length ? blocks[lo]!.blockId : null;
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
};

/** Headless editor sync: enlists the scheduler seat, attaches the plugin, and streams blocks. */
export function ProseCheckRuntime({
  editor,
  scrollRef,
  documentId,
  draftId,
  active,
  canOwn,
  eligibleDocument,
}: ProseCheckRuntimeProps) {
  const bridge = useProseCheckBridge();
  const live = canOwn && active && eligibleDocument && editor !== null && !editor.isDestroyed;
  const [seat, setSeat] = useState<DocumentCheckSeat | null>(null);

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

  useEffect(() => {
    if (!viewKey || !seat || !editor || editor.isDestroyed) {
      bridge.setViewKey(null);
      return;
    }
    const detach = attachProseCheckPlugin(editor);
    let editedBlockId: string | null = null;
    const viewportStartBlockId = () =>
      firstVisibleBlockId(editor, scrollRef.current, bridge.blocksRef.current);
    const push = () => {
      bridge.blocksRef.current = extractEligibleBlocks(editor.state.doc);
      seat.update({
        viewKey,
        blocks: bridge.blocksRef.current,
        editedBlockId,
        viewportStartBlockId,
      });
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      const touched = touchedBlocks(transaction);
      const first = touched.keys().next();
      if (!first.done) editedBlockId = first.value;
      push();
    };
    push();
    bridge.setViewKey(viewKey);
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
      detach();
      bridge.blocksRef.current = [];
      bridge.setViewKey(null);
    };
  }, [bridge, editor, scrollRef, seat, viewKey]);

  return null;
}
