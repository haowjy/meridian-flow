import { t } from "@lingui/core/macro";
import type { MessageDoc, ReferenceNodeInput } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import {
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useAccountId } from "@/client/account/account-context";
import type { ComposerFoldedAttrs } from "@/client/chat-submissions/composer-document";
import {
  type ComposerDraftScope,
  composerSessionDraft,
} from "@/client/chat-submissions/composer-drafts";
import {
  type DocumentCheck,
  type DocumentCheckSeat,
  formatPreliminaryCheckTurn,
} from "@/core/prose-check";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { documentDisplayName } from "@/features/chat/document-display-name";
import { buildFoldedMessageDoc } from "@/features/chat/send-to-open-chat";
import { useOptionalChatNavigation } from "@/features/project/routing/chat-navigation";
import { useOptionalPlace, useOptionalShowingChat } from "@/features/project/side/SideView";
import { clampFoldedSummary, openAskAiComposer } from "../surfaces/ask-ai";
import {
  AiCheckBubble,
  type ElevatedParagraphItem,
  type PendingParagraphItem,
} from "./AiCheckBubble";
import { AiCheckPill } from "./AiCheckPill";
import {
  type ExtractedBlock,
  extractEligibleBlocks,
  mapRawSpanToPmRanges,
  touchedBlocks,
} from "./extract-blocks";
import { type ActiveFindingPopover, FindingPopover } from "./FindingPopover";
import {
  attachProseCheckPlugin,
  flashProseCheckBlock,
  syncProseCheckDecorations,
} from "./ProseCheckExtension";
import { useDocumentCheckSource, useProseCheckDetector } from "./runtime-hooks";
import { useShowInText } from "./useShowInText";

type ProseCheckControllerProps = {
  editor: Editor | null;
  scrollRef: RefObject<HTMLElement | null>;
  projectId: string | null;
  documentId: string;
  draftId: string | null;
  holderUri: string | null;
  active: boolean;
  /** False in the Notepad popout. Only the owning editor (`seats.ts`) checks its document; others show plain word count. */
  canOwn: boolean;
  /** True only for non-note, non-trashed prose documents with word count visible. */
  eligibleDocument: boolean;
  /** True in Clean prose mode — hides both the pill segment and all in-editor marks. */
  cleanMode: boolean;
};

const HOVER_CLOSE_DELAY_MS = 140;
const noSubscription = () => () => {};

function snippetForBlock(text: string, findingExcerpt?: string): string {
  const source = (findingExcerpt ?? text).replace(/\s+/g, " ").trim();
  if (source.length <= 72) return source;
  return `${source.slice(0, 71).trimEnd()}…`;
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

export function useProseCheckController({
  editor,
  scrollRef,
  projectId,
  documentId,
  draftId,
  holderUri,
  active,
  canOwn,
  eligibleDocument,
  cleanMode,
}: ProseCheckControllerProps) {
  const detector = useProseCheckDetector();
  const source = useDocumentCheckSource();
  const [showInText, setShowInText] = useShowInText();
  const settingsNav = useSettingsNavigation();

  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [activePopover, setActivePopover] = useState<ActiveFindingPopover | null>(null);
  const popoverRef = useRef(activePopover);
  popoverRef.current = activePopover;
  /** Latest eligible blocks; kept out of React state so typing doesn't re-render the editor. */
  const blocksRef = useRef<readonly ExtractedBlock[]>([]);

  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  // `active` is false for kept editors, so this is the on-screen document.
  const live = canOwn && active && eligibleDocument && editor !== null && !editor.isDestroyed;
  const [seat, setSeat] = useState<DocumentCheckSeat | null>(null);

  useEffect(() => {
    if (!live) return;
    const next = source.enlist();
    setSeat(next);
    return () => {
      next.release();
      setSeat(null);
    };
  }, [live, source]);

  const owned = useSyncExternalStore(
    seat ? source.subscribe : noSubscription,
    () => seat !== null && source.getOwner() === seat,
    () => false,
  );
  const viewKey = owned && live ? `${documentId}:${draftId ?? "live"}` : null;

  const documentCheck = useSyncExternalStore(
    viewKey ? source.subscribe : noSubscription,
    source.getSnapshot,
    source.getSnapshot,
  );

  // While this editor owns the scheduler, attach the marks plugin and feed it
  // the document's blocks straight from editor transactions.
  useEffect(() => {
    if (!viewKey || !seat || !editor || editor.isDestroyed) return;
    const detach = attachProseCheckPlugin(editor);
    let editedBlockId: string | null = null;
    const viewportStartBlockId = () =>
      firstVisibleBlockId(editor, scrollRef.current, blocksRef.current);
    const push = () => {
      blocksRef.current = extractEligibleBlocks(editor.state.doc);
      seat.update({ viewKey, blocks: blocksRef.current, editedBlockId, viewportStartBlockId });
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      const touched = touchedBlocks(transaction);
      const first = touched.keys().next();
      if (!first.done) editedBlockId = first.value;
      const open = popoverRef.current;
      if (open && touched.has(open.blockId)) setActivePopover(null);
      push();
    };
    push();
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
      detach();
      blocksRef.current = [];
      setActivePopover(null);
    };
  }, [editor, scrollRef, seat, viewKey]);

  const marks = Boolean(viewKey) && showInText && !cleanMode;

  // Close the popover once its paragraph is no longer an elevated, scored result.
  useEffect(() => {
    if (!marks || documentCheck.status.kind === "off") {
      setActivePopover(null);
      return;
    }
    setActivePopover((current) => {
      if (!current) return null;
      const latest = documentCheck.results.get(current.blockId);
      if (latest?.status !== "scored" || !latest.meld || latest.meld.pAi < 0.5) return null;
      return current;
    });
  }, [marks, documentCheck.status.kind, documentCheck.results]);

  useEffect(() => {
    if (!viewKey || !editor || editor.isDestroyed) return;
    syncProseCheckDecorations(editor, {
      marks,
      results: documentCheck.results,
      activeFindingId: activePopover?.finding?.id ?? null,
    });
  }, [editor, viewKey, marks, documentCheck.results, activePopover?.finding?.id]);

  // Derive sorted elevated paragraphs & pending paragraphs for the bubble
  const { elevated, pending, highCount, moderateCount } = useMemo(() => {
    const elevatedItems: ElevatedParagraphItem[] = [];
    const pendingItems: PendingParagraphItem[] = [];
    let high = 0;
    let moderate = 0;

    for (const block of blocksRef.current) {
      const result = documentCheck.results.get(block.blockId);
      if (!result) continue;
      if (result.status === "scoring" || result.status === "queued") {
        pendingItems.push({
          block,
          status: result.status,
          snippet: snippetForBlock(block.text),
        });
        continue;
      }
      if (result.status === "scored" && result.meld && result.meld.pAi >= 0.5) {
        const pct = Math.round(result.meld.pAi * 100);
        const band = result.meld.band === "high" ? "high" : "moderate";
        if (band === "high") high += 1;
        else moderate += 1;
        elevatedItems.push({
          block,
          result,
          snippet: snippetForBlock(block.text, result.findings[0]?.excerpt),
          pct,
          band,
        });
      }
    }

    elevatedItems.sort((a, b) => (b.result.meld?.pAi ?? 0) - (a.result.meld?.pAi ?? 0));
    return {
      elevated: elevatedItems,
      pending: pendingItems,
      highCount: high,
      moderateCount: moderate,
    };
  }, [documentCheck.results]);

  // Click on an underlined finding or a gutter score opens its popover.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !marks) return;
    const dom = editor.view.dom;

    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const findingEl = target.closest<HTMLElement>("[data-prose-check-finding]");
      const gutterEl = target.closest<HTMLElement>("[data-prose-check-gutter]");
      const blockId = findingEl
        ? findingEl.dataset.proseCheckBlock
        : gutterEl?.dataset.proseCheckGutter;
      if (!blockId) return;

      const block = blocksRef.current.find((b) => b.blockId === blockId);
      const result = documentCheck.results.get(blockId);
      if (!block || result?.status !== "scored" || !result.meld || result.meld.pAi < 0.5) return;

      const findingId = findingEl?.dataset.proseCheckFinding ?? null;
      const finding = findingId
        ? (result.findings.find((f) => f.id === findingId) ?? null)
        : (result.findings[0] ?? null);
      const anchorSelector = findingId
        ? `[data-prose-check-finding="${CSS.escape(findingId)}"]`
        : `[data-prose-check-gutter="${CSS.escape(blockId)}"]`;

      event.stopPropagation();
      setPinned(false);
      setHovered(false);
      setActivePopover({
        blockId,
        paragraphNumber: block.paragraphNumber,
        result,
        finding,
        anchorSelector,
      });
    };

    dom.addEventListener("click", onClick);
    return () => dom.removeEventListener("click", onClick);
  }, [documentCheck.results, editor, marks]);

  // Bubble hover / pin / Escape / outside-click management
  const bubbleOpen = hovered || pinned;

  const cancelHoverClose = useCallback(() => {
    if (hoverCloseTimer.current !== null) {
      clearTimeout(hoverCloseTimer.current);
      hoverCloseTimer.current = null;
    }
  }, []);

  const handlePointerEnter = useCallback(() => {
    cancelHoverClose();
    setHovered(true);
  }, [cancelHoverClose]);

  const handlePointerLeave = useCallback(() => {
    cancelHoverClose();
    hoverCloseTimer.current = setTimeout(() => {
      hoverCloseTimer.current = null;
      setHovered(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [cancelHoverClose]);

  useEffect(() => () => cancelHoverClose(), [cancelHoverClose]);

  useEffect(() => {
    if (!bubbleOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (anchorRef.current?.contains(target)) return;
      setPinned(false);
      setHovered(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const focusInside = anchorRef.current?.contains(document.activeElement) ?? false;
      setPinned(false);
      setHovered(false);
      if (focusInside) triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [bubbleOpen]);

  const handleTogglePin = useCallback(() => {
    setPinned((current) => {
      const next = !current;
      if (!next) setHovered(false);
      return next;
    });
  }, []);

  const handleJumpToParagraph = useCallback(
    (blockId: string) => {
      if (!editor || editor.isDestroyed) return;
      flashProseCheckBlock(editor, blockId);
    },
    [editor],
  );

  const documentTitle = useMemo(
    () => (holderUri ? documentDisplayName(holderUri) : "this document"),
    [holderUri],
  );

  const handleCloseBubble = useCallback(() => {
    setPinned(false);
    setHovered(false);
  }, []);

  const handlePopoverAskAi = useCallback(() => {
    if (!editor || editor.isDestroyed || !activePopover) return;
    const block = blocksRef.current.find((b) => b.blockId === activePopover.blockId);
    if (!block) return;
    const foldedTurn = formatPreliminaryCheckTurn({
      documentTitle,
      backend: documentCheck.backend,
      paragraphs: [
        {
          paragraphNumber: block.paragraphNumber,
          blockNumber: block.blockNumber,
          text: block.text,
          result: activePopover.result,
          focusFinding: activePopover.finding,
        },
      ],
    });
    const findingRanges = activePopover.finding
      ? mapRawSpanToPmRanges(block, activePopover.finding.start, activePopover.finding.end)
      : [];
    const fallbackRange =
      block.endPos - 1 > block.pos + 1
        ? { from: block.pos + 1, to: block.endPos - 1 }
        : { from: block.pos, to: block.endPos };
    const range =
      findingRanges.length > 0
        ? { from: findingRanges[0].from, to: findingRanges[findingRanges.length - 1].to }
        : fallbackRange;
    openAskAiComposer(editor, {
      range,
      folded: {
        summary: clampFoldedSummary(foldedTurn.summary),
        text: foldedTurn.text,
      },
      placeholder: t`Add a note, or press Enter to send preliminary check`,
    });
    setActivePopover(null);
  }, [activePopover, documentCheck.backend, documentTitle, editor]);

  const handlePopoverIgnore = useCallback(() => {
    if (!activePopover) return;
    if (activePopover.finding) {
      documentCheck.ignore(activePopover.blockId, activePopover.finding.id);
    } else {
      for (const finding of activePopover.result.findings) {
        documentCheck.ignore(activePopover.blockId, finding.id);
      }
    }
    setActivePopover(null);
  }, [activePopover, documentCheck]);

  const handleOpenSettings = useCallback(() => {
    setPinned(false);
    setHovered(false);
    settingsNav.open("preferences");
  }, [settingsNav]);

  const showPillSegment =
    Boolean(viewKey) && !cleanMode && detector !== null && detector.state.kind !== "unsupported";

  const pillSegment =
    showPillSegment && detector ? (
      <AiCheckPill
        detector={detector}
        documentCheck={documentCheck}
        flaggedCount={elevated.length}
        highCount={highCount}
        expanded={bubbleOpen}
        triggerRef={triggerRef}
        onTogglePin={handleTogglePin}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
      />
    ) : null;

  const bubble =
    showPillSegment && detector && bubbleOpen ? (
      <div className="pb-2" onPointerEnter={handlePointerEnter} onPointerLeave={handlePointerLeave}>
        <ProseCheckBubblePanel
          projectId={projectId}
          documentId={documentId}
          documentTitle={documentTitle}
          holderUri={holderUri}
          detector={detector}
          documentCheck={documentCheck}
          elevated={elevated}
          pending={pending}
          highCount={highCount}
          moderateCount={moderateCount}
          showInText={showInText}
          onShowInTextChange={setShowInText}
          onJumpToParagraph={handleJumpToParagraph}
          onSent={handleCloseBubble}
          onOpenSettings={handleOpenSettings}
        />
      </div>
    ) : null;

  const popover = activePopover ? (
    <FindingPopover
      editor={editor}
      popover={activePopover}
      backend={documentCheck.backend}
      onAskAi={handlePopoverAskAi}
      onIgnore={handlePopoverIgnore}
      onClose={() => setActivePopover(null)}
    />
  ) : null;

  return {
    anchorRef,
    pillSegment,
    bubble,
    popover,
  };
}

function ProseCheckBubblePanel({
  projectId,
  documentId,
  documentTitle,
  holderUri,
  detector,
  documentCheck,
  elevated,
  pending,
  highCount,
  moderateCount,
  showInText,
  onShowInTextChange,
  onJumpToParagraph,
  onSent,
  onOpenSettings,
}: {
  projectId: string | null;
  documentId: string;
  documentTitle: string;
  holderUri: string | null;
  detector: NonNullable<ReturnType<typeof useProseCheckDetector>>;
  documentCheck: DocumentCheck;
  elevated: readonly ElevatedParagraphItem[];
  pending: readonly PendingParagraphItem[];
  highCount: number;
  moderateCount: number;
  showInText: boolean;
  onShowInTextChange: (next: boolean) => void;
  onJumpToParagraph: (blockId: string) => void;
  onSent: () => void;
  onOpenSettings: () => void;
}) {
  const accountId = useAccountId();
  const showingChat = useOptionalShowingChat();
  const place = useOptionalPlace();
  const chatNav = useOptionalChatNavigation();

  const handleSendFindings = useCallback(() => {
    if (!projectId || elevated.length === 0 || !holderUri) return;
    const foldedTurn = formatPreliminaryCheckTurn({
      documentTitle,
      backend: documentCheck.backend,
      paragraphs: elevated.map((item) => ({
        paragraphNumber: item.block.paragraphNumber,
        blockNumber: item.block.blockNumber,
        text: item.block.text,
        result: item.result,
      })),
    });
    const reference: ReferenceNodeInput = {
      kind: "document",
      documentId,
      uri: holderUri,
      label: documentTitle,
    };
    const folded: ComposerFoldedAttrs = {
      summary: clampFoldedSummary(foldedTurn.summary),
      text: foldedTurn.text,
    };
    const doc = buildFoldedMessageDoc({ reference, folded }) as MessageDoc;
    const targetThreadId = typeof showingChat === "string" ? showingChat : null;
    const pane = place?.({ kind: "chat", chatId: targetThreadId }) ?? "main";
    if (pane === "main" && showingChat === undefined) {
      void chatNav?.openNewChat();
    }
    const scope: ComposerDraftScope = targetThreadId
      ? { kind: "chat", id: targetThreadId }
      : { kind: pane === "side" ? "side-new-chat" : "new-chat", id: projectId };
    composerSessionDraft(accountId, scope).appendDoc(doc, { focus: true });
    onSent();
  }, [
    accountId,
    chatNav,
    documentCheck.backend,
    documentId,
    documentTitle,
    elevated,
    holderUri,
    onSent,
    place,
    projectId,
    showingChat,
  ]);

  return (
    <AiCheckBubble
      detector={detector}
      documentCheck={documentCheck}
      elevated={elevated}
      pending={pending}
      highCount={highCount}
      moderateCount={moderateCount}
      showInText={showInText}
      onShowInTextChange={onShowInTextChange}
      onJumpToParagraph={onJumpToParagraph}
      onSendFindings={handleSendFindings}
      onOpenSettings={onOpenSettings}
    />
  );
}
