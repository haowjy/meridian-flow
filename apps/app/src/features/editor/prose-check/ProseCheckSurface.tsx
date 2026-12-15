import { t } from "@lingui/core/macro";
import type { ReferenceNodeInput } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ComposerFoldedAttrs } from "@/client/chat-submissions/composer-document";
import { notifyFailure } from "@/components/app/failure-toast";
import { formatPreliminaryCheckTurn } from "@/core/prose-check";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { documentDisplayName } from "@/features/chat/document-display-name";
import { buildFoldedMessageEnvelope, useSendToOpenChat } from "@/features/chat/send-to-open-chat";
import { clampFoldedSummary, openAskAiComposer } from "../surfaces/ask-ai";
import {
  AiCheckBubble,
  type ElevatedParagraphItem,
  type PendingParagraphItem,
} from "./AiCheckBubble";
import { AiCheckPill } from "./AiCheckPill";
import { type ExtractedBlock, extractEligibleBlocks, mapRawSpanToPmRanges } from "./extract-blocks";
import { type ActiveFindingPopover, FindingPopover } from "./FindingPopover";
import {
  attachProseCheckPlugin,
  flashProseCheckBlock,
  syncProseCheckDecorations,
  touchedBlockIdsInTransaction,
} from "./ProseCheckExtension";
import { useProseCheckDetector, useProseCheckDocument } from "./runtime-hooks";
import { useShowInText } from "./useShowInText";

type ProseCheckSurfaceProps = {
  editor: Editor | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  projectId: string | null;
  documentId: string;
  draftId: string | null;
  holderUri: string | null;
  active: boolean;
  /** True only for non-note, non-trashed prose documents with word count visible. */
  eligibleDocument: boolean;
  /** True in Clean prose mode — hides both the pill segment and all in-editor marks. */
  cleanMode: boolean;
  /** Where to portal the bottom-right pill segment + hover bubble. */
  pillSlot: React.ReactNode;
};

const HOVER_CLOSE_DELAY_MS = 140;

function snippetForBlock(text: string, findingExcerpt?: string): string {
  const source = (findingExcerpt ?? text).replace(/\s+/g, " ").trim();
  if (source.length <= 72) return source;
  return `${source.slice(0, 71).trimEnd()}…`;
}

export function useProseCheckController({
  editor,
  scrollRef,
  projectId,
  documentId,
  draftId,
  holderUri,
  active,
  eligibleDocument,
  cleanMode,
}: Omit<ProseCheckSurfaceProps, "pillSlot">) {
  const detector = useProseCheckDetector();
  const [showInText, setShowInText] = useShowInText();
  const settingsNav = useSettingsNavigation();

  const [blocks, setBlocks] = useState<readonly ExtractedBlock[]>(() =>
    editor && !editor.isDestroyed && eligibleDocument
      ? extractEligibleBlocks(editor.state.doc)
      : [],
  );
  const [editedBlockId, setEditedBlockId] = useState<string | null>(null);
  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [activePopover, setActivePopover] = useState<ActiveFindingPopover | null>(null);

  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const viewKey =
    active && eligibleDocument && editor && !editor.isDestroyed
      ? `${documentId}:${draftId ?? "live"}`
      : null;

  // Attach/detach the ephemeral ProseMirror decoration plugin for the active view
  useEffect(() => {
    if (!editor || editor.isDestroyed || !eligibleDocument) return;
    return attachProseCheckPlugin(editor);
  }, [editor, eligibleDocument]);

  // Extract eligible blocks and track edited blocks on document changes
  useEffect(() => {
    if (!editor || editor.isDestroyed || !eligibleDocument) {
      setBlocks([]);
      setEditedBlockId(null);
      return;
    }

    setBlocks(extractEligibleBlocks(editor.state.doc));
    setEditedBlockId(null);
    setActivePopover(null);

    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      const touched = touchedBlockIdsInTransaction(transaction);
      setBlocks(extractEligibleBlocks(editor.state.doc));
      if (touched.size > 0) {
        const firstTouched = touched.values().next().value ?? null;
        setEditedBlockId(firstTouched);
        setActivePopover((current) => (current && touched.has(current.blockId) ? null : current));
      }
    };

    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, eligibleDocument, viewKey]);

  const checkBlocks = useMemo(
    () => blocks.map((b) => ({ blockId: b.blockId, text: b.text })),
    [blocks],
  );
  const visibleBlockIds = useMemo(() => blocks.map((b) => b.blockId), [blocks]);

  const documentCheck = useProseCheckDocument({
    viewKey,
    blocks: checkBlocks,
    editedBlockId,
    visibleBlockIds,
  });

  // Close popover if Show in text turns off, Clean prose turns on, view changes,
  // or the underlying paragraph result is no longer elevated/scored.
  useEffect(() => {
    if (!showInText || cleanMode || !viewKey || documentCheck.status.kind === "off") {
      setActivePopover(null);
      return;
    }
    setActivePopover((current) => {
      if (!current) return null;
      const latest = documentCheck.results.get(current.blockId);
      if (latest?.status !== "scored" || !latest.meld || latest.meld.pAi < 0.5) {
        return null;
      }
      return current;
    });
  }, [showInText, cleanMode, viewKey, documentCheck.status.kind, documentCheck.results]);

  // Sync decorations whenever results, Show in text, Clean prose, or active finding change
  useEffect(() => {
    if (!editor || editor.isDestroyed || !eligibleDocument) return;
    syncProseCheckDecorations(editor, {
      showInText: Boolean(viewKey) && showInText,
      cleanMode,
      resultsByBlockId: documentCheck.results,
      activeFindingId: activePopover?.finding?.id ?? null,
    });
  }, [
    editor,
    eligibleDocument,
    viewKey,
    showInText,
    cleanMode,
    documentCheck.results,
    activePopover?.finding?.id,
  ]);

  // Derive sorted elevated paragraphs & pending paragraphs for the bubble
  const { elevated, pending, highCount, moderateCount } = useMemo(() => {
    const elevatedItems: ElevatedParagraphItem[] = [];
    const pendingItems: PendingParagraphItem[] = [];
    let high = 0;
    let moderate = 0;

    for (const block of blocks) {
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
  }, [blocks, documentCheck.results]);

  // Click handler on ProseMirror DOM for underlined findings and gutter scores
  useEffect(() => {
    if (!editor || editor.isDestroyed || !eligibleDocument || !showInText || cleanMode) return;
    const dom = editor.view.dom;

    const onClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const findingEl = target.closest<HTMLElement>("[data-prose-check-finding]");
      const gutterEl = target.closest<HTMLElement>("[data-prose-check-gutter]");
      const hitEl = findingEl ?? gutterEl;
      if (!hitEl) return;

      const blockId = findingEl
        ? findingEl.dataset.proseCheckBlock
        : gutterEl?.dataset.proseCheckGutter;
      if (!blockId) return;

      const block = blocks.find((b) => b.blockId === blockId);
      const result = documentCheck.results.get(blockId);
      if (
        !block ||
        !result ||
        result.status !== "scored" ||
        !result.meld ||
        result.meld.pAi < 0.5
      ) {
        return;
      }

      const findingId = findingEl?.dataset.proseCheckFinding ?? null;
      const finding = findingId
        ? (result.findings.find((f) => f.id === findingId) ?? null)
        : (result.findings[0] ?? null);

      event.stopPropagation();
      setPinned(false);
      setHovered(false);
      setActivePopover({
        blockId,
        paragraphNumber: block.paragraphNumber,
        result,
        finding,
        anchorRect: hitEl.getBoundingClientRect(),
      });
    };

    dom.addEventListener("click", onClick);
    return () => dom.removeEventListener("click", onClick);
  }, [blocks, cleanMode, documentCheck.results, editor, eligibleDocument, showInText]);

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
    const block = blocks.find((b) => b.blockId === activePopover.blockId);
    if (!block) return;
    const foldedTurn = formatPreliminaryCheckTurn({
      documentTitle,
      backend: documentCheck.backend,
      paragraphs: [
        {
          paragraphNumber: block.paragraphNumber,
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
  }, [activePopover, blocks, documentCheck.backend, documentTitle, editor]);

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
    active &&
    eligibleDocument &&
    !cleanMode &&
    detector !== null &&
    detector.state.kind !== "unsupported";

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

  const popover =
    activePopover && scrollRef.current
      ? createPortal(
          <FindingPopover
            popover={activePopover}
            backend={documentCheck.backend}
            scrollContainer={scrollRef.current}
            onAskAi={handlePopoverAskAi}
            onIgnore={handlePopoverIgnore}
            onClose={() => setActivePopover(null)}
          />,
          scrollRef.current,
        )
      : null;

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
  documentCheck: ReturnType<typeof useProseCheckDocument>;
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
  const sendToOpenChat = useSendToOpenChat(projectId);

  const handleSendFindings = useCallback(() => {
    if (elevated.length === 0 || !holderUri) return;
    const foldedTurn = formatPreliminaryCheckTurn({
      documentTitle,
      backend: documentCheck.backend,
      paragraphs: elevated.map((item) => ({
        paragraphNumber: item.block.paragraphNumber,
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
    const envelope = buildFoldedMessageEnvelope({ reference, folded });
    const sent = sendToOpenChat({ envelope, titleHint: folded.summary });
    if (!sent) {
      notifyFailure({
        key: "prose-check-send-findings",
        title: t`Couldn't send message`,
      });
      return;
    }
    onSent();
  }, [
    documentCheck.backend,
    documentId,
    documentTitle,
    elevated,
    holderUri,
    onSent,
    sendToOpenChat,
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
