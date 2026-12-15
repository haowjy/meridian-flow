import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { type RefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { formatPreliminaryCheckTurn } from "@/core/prose-check/preliminary-check-prompt";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import {
  AiCheckBubble,
  type ElevatedParagraphItem,
  type PendingParagraphItem,
} from "./AiCheckBubble";
import { AiCheckPill } from "./AiCheckPill";
import { openFindingAskAi, sendFindingsToOpenChat } from "./chat-join";
import { type ExtractedBlock, extractEligibleBlocks } from "./extract-blocks";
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

function titleFromUri(holderUri: string | null): string {
  if (!holderUri) return "this document";
  const last = holderUri.split("/").pop() ?? "";
  return last.replace(/\.md$/i, "").trim() || "this document";
}

function snippetForBlock(text: string, findingExcerpt?: string): string {
  const source = (findingExcerpt ?? text).replace(/\s+/g, " ").trim();
  if (source.length <= 72) return source;
  return `${source.slice(0, 71).trimEnd()}…`;
}

export function useProseCheckController({
  editor,
  scrollRef,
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

  const documentTitle = useMemo(() => titleFromUri(holderUri), [holderUri]);

  const handleSendFindings = useCallback(() => {
    if (!editor || editor.isDestroyed || elevated.length === 0) return;
    const foldedTurn = formatPreliminaryCheckTurn({
      documentTitle,
      backend: documentCheck.backend,
      paragraphs: elevated.map((item) => ({
        paragraphNumber: item.block.paragraphNumber,
        text: item.block.text,
        result: item.result,
      })),
    });
    sendFindingsToOpenChat({
      editor,
      documentId,
      documentTitle,
      holderUri,
      foldedTurn,
    });
    setPinned(false);
    setHovered(false);
  }, [documentCheck.backend, documentId, documentTitle, editor, elevated, holderUri]);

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
    openFindingAskAi({
      editor,
      documentId,
      documentTitle,
      holderUri,
      blockId: block.blockId,
      paragraphNumber: block.paragraphNumber,
      paragraphPos: block.pos,
      paragraphEndPos: block.endPos,
      anchorRect: activePopover.anchorRect,
      result: activePopover.result,
      finding: activePopover.finding,
      foldedTurn,
    });
    setActivePopover(null);
  }, [activePopover, blocks, documentCheck.backend, documentId, documentTitle, editor, holderUri]);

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
        <AiCheckBubble
          detector={detector}
          documentCheck={documentCheck}
          elevated={elevated}
          pending={pending}
          highCount={highCount}
          moderateCount={moderateCount}
          showInText={showInText}
          onShowInTextChange={setShowInText}
          onJumpToParagraph={handleJumpToParagraph}
          onSendFindings={handleSendFindings}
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
