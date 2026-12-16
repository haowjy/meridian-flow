import type { ReferenceNodeInput } from "@meridian/thread-client";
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
import { getEditorChrome, hoverOwner } from "@/core/editor/chrome";
import {
  type DocumentCheckSeat,
  documentCheckSource,
  type FlaggedSpan,
  formatPreliminaryCheckTurn,
  isParagraphFlagged,
  type ParagraphCheckResult,
  type PreliminaryCheckParagraph,
  useLocalDetector,
} from "@/core/prose-check";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { documentDisplayName } from "@/features/chat/document-display-name";
import { useStageInChat } from "@/features/chat/stage-in-chat";
import {
  AiCheckBubble,
  type ElevatedParagraphItem,
  type FindingListView,
  type FindingSnippet,
  type PendingParagraphItem,
} from "./AiCheckBubble";
import { AiCheckPill } from "./AiCheckPill";
import { type ExtractedBlock, extractEligibleBlocks, touchedBlocks } from "./extract-blocks";
import { FindingHint, FindingPopover, type FindingView, findingSelector } from "./FindingCard";
import {
  attachProseCheckPlugin,
  type FindingRef,
  flashProseCheckBlock,
  proseCheckFindingAt,
  syncProseCheckDecorations,
} from "./ProseCheckExtension";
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

/**
 * A row's text, cut to about two lines of the bubble by length rather than by a CSS
 * clamp: a clamp hides overflow, which also clips the squiggle under the phrase.
 */
const SNIPPET_CHARS = 64;

function clip(text: string, budget: number): string {
  if (text.length <= budget) return text;
  const cut = text.slice(0, Math.max(0, budget));
  const atWord = cut.slice(0, cut.lastIndexOf(" ") + 1 || cut.length).trimEnd();
  return `${atWord}…`;
}

function snippetForBlock(text: string): FindingSnippet {
  return { before: clip(text.replace(/\s+/g, " ").trim(), SNIPPET_CHARS), phrase: "", after: "" };
}

/** Leads with the flagged phrase, so the squiggle starts the row. */
function snippetForFinding(text: string, finding: FlaggedSpan): FindingSnippet {
  const flat = (value: string) => value.replace(/\s+/g, " ");
  const lead = text.slice(0, finding.start).trimEnd();
  const before = lead === "" || /[.!?]["”’)]?$/.test(lead) ? "" : "…";
  const phrase = flat(text.slice(finding.start, finding.end)).trim();
  const rest = flat(text.slice(finding.end)).trimEnd();
  return { before, phrase, after: clip(rest, SNIPPET_CHARS - before.length - phrase.length) };
}

function strongestFinding(findings: readonly FlaggedSpan[]): FlaggedSpan | undefined {
  return findings.reduce<FlaggedSpan | undefined>(
    (best, finding) => (!best || finding.strength > best.strength ? finding : best),
    undefined,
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

function findingRefOf(element: Element): FindingRef | null {
  const span = element.closest<HTMLElement>("[data-prose-check-finding]");
  const blockId = span?.dataset.proseCheckBlock;
  const findingId = span?.dataset.proseCheckFinding;
  return blockId && findingId ? { blockId, findingId } : null;
}

function findingView(
  results: ReadonlyMap<string, ParagraphCheckResult>,
  ref: FindingRef,
): FindingView | null {
  const result = results.get(ref.blockId);
  if (!isParagraphFlagged(result)) return null;
  const finding = result.findings.find((f) => f.id === ref.findingId);
  return finding ? { blockId: ref.blockId, result, finding } : null;
}

/** Inside the box spanning both rects: the path the pointer takes from the underline into its card. */
function betweenBoxes(anchor: Element, card: Element, x: number, y: number): boolean {
  const a = anchor.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  return (
    x >= Math.min(a.left, c.left) &&
    x <= Math.max(a.right, c.right) &&
    y >= Math.min(a.top, c.top) &&
    y <= Math.max(a.bottom, c.bottom)
  );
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
  const detector = useLocalDetector();
  const source = documentCheckSource;
  const [showInText, setShowInText] = useShowInText();
  const [listView, setListView] = useState<FindingListView>({ band: null, sort: "order" });
  const settingsNav = useSettingsNavigation();

  const [hovered, setHovered] = useState(false);
  const [pinned, setPinned] = useState(false);
  // Hovering an underline shows its card; a click or Alt+Enter pins it.
  const [card, setCard] = useState<(FindingRef & { pinned: boolean }) | null>(null);
  const cardStateRef = useRef(card);
  cardStateRef.current = card;
  const hintRef = useRef<HTMLDivElement | null>(null);
  const setHint = useCallback((element: HTMLDivElement | null) => {
    hintRef.current = element;
  }, []);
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
      const open = cardStateRef.current;
      if (open && touched.has(open.blockId)) setCard(null);
      push();
    };
    push();
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
      detach();
      blocksRef.current = [];
      setCard(null);
    };
  }, [editor, scrollRef, seat, viewKey]);

  const marks = Boolean(viewKey) && showInText && !cleanMode;

  const resultsRef = useRef(documentCheck.results);
  resultsRef.current = documentCheck.results;
  const cardView = useMemo(
    () => (card && marks ? findingView(documentCheck.results, card) : null),
    [card, marks, documentCheck.results],
  );

  // Close the card once its finding is no longer underlined.
  useEffect(() => {
    if (card && !cardView) setCard(null);
  }, [card, cardView]);

  useEffect(() => {
    if (!viewKey || !editor || editor.isDestroyed) return;
    syncProseCheckDecorations(editor, {
      marks,
      results: documentCheck.results,
      activeFindingId: card?.pinned ? card.findingId : null,
    });
  }, [editor, viewKey, marks, documentCheck.results, card?.pinned, card?.findingId]);

  // Elevated and pending paragraphs for the bubble, in document order
  const { elevated, pending, highCount, moderateCount, ignoredCount } = useMemo(() => {
    const elevatedItems: ElevatedParagraphItem[] = [];
    const pendingItems: PendingParagraphItem[] = [];
    let high = 0;
    let moderate = 0;
    let ignored = 0;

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
      if (result.status === "scored" && result.ignoredCount > 0) {
        ignored += 1;
      }
      if (isParagraphFlagged(result)) {
        const pct = result.meld.percent;
        const band = result.meld.band === "high" ? "high" : "moderate";
        if (band === "high") high += 1;
        else moderate += 1;
        elevatedItems.push({
          block,
          result,
          finding: strongestFinding(result.findings),
          snippet: (() => {
            const top = strongestFinding(result.findings);
            return top ? snippetForFinding(block.text, top) : snippetForBlock(block.text);
          })(),
          pct,
          band,
        });
      }
    }

    return {
      elevated: elevatedItems,
      pending: pendingItems,
      highCount: high,
      moderateCount: moderate,
      ignoredCount: ignored,
    };
  }, [documentCheck.results]);

  // The kernel's hover lane opens the card after the editor's hover delay and
  // holds it while the pointer crosses from the underline into the card.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !marks) return;
    const chrome = getEditorChrome(editor);
    const view = editor.view;
    const show = (ref: FindingRef | null, pinned: boolean) =>
      setCard((current) => {
        if (current?.pinned && !pinned) return current;
        if (!ref) return null;
        if (current?.findingId === ref.findingId && current.pinned === pinned) return current;
        return findingView(resultsRef.current, ref) ? { ...ref, pinned } : null;
      });

    const releaseHover = chrome?.registerHoverAnchor<FindingRef>({
      id: "prose-check-finding",
      probe: ({ element }) => {
        const ref = findingRefOf(element);
        const owner = ref && hoverOwner(view, element);
        return ref && owner ? { owner, value: ref } : null;
      },
      holds: (ref, at) => {
        const hint = hintRef.current;
        const anchor = view.dom.querySelector(findingSelector(ref.findingId));
        return Boolean(hint && anchor && betweenBoxes(anchor, hint, at.x, at.y));
      },
      onSettle: (ref) => show(ref, false),
    });

    const releaseKeymap = chrome?.registerKeymap({
      id: "prose-check-finding",
      scope: "block",
      bindings: {
        "Alt-Enter": (state) => {
          const ref = proseCheckFindingAt(state);
          if (!ref) return false;
          show(ref, true);
          return true;
        },
      },
    });

    const onClick = (event: MouseEvent) => {
      const ref = event.target instanceof Element ? findingRefOf(event.target) : null;
      if (!ref) return;
      event.stopPropagation();
      setPinned(false);
      setHovered(false);
      show(ref, true);
    };
    view.dom.addEventListener("click", onClick);

    return () => {
      releaseHover?.();
      releaseKeymap?.();
      view.dom.removeEventListener("click", onClick);
    };
  }, [editor, marks]);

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
    (blockId: string, finding?: FlaggedSpan) => {
      if (!editor || editor.isDestroyed) return;
      flashProseCheckBlock(editor, blockId, finding);
      if (!finding || !marks) return;
      setPinned(false);
      setHovered(false);
      setCard({ blockId, findingId: finding.id, pinned: true });
    },
    [editor, marks],
  );

  const documentTitle = useMemo(
    () => (holderUri ? documentDisplayName(holderUri) : "this document"),
    [holderUri],
  );
  const stageInChat = useStageInChat(projectId);
  const stageFindings = useCallback(
    (paragraphs: readonly PreliminaryCheckParagraph[]) => {
      if (paragraphs.length === 0 || !holderUri) return;
      const folded = formatPreliminaryCheckTurn({
        documentTitle,
        paragraphs,
      });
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

  const handleCloseBubble = useCallback(() => {
    setPinned(false);
    setHovered(false);
  }, []);

  const handlePopoverAskAi = useCallback(() => {
    if (!cardView) return;
    const block = blocksRef.current.find((b) => b.blockId === cardView.blockId);
    if (!block) return;
    stageFindings([
      {
        paragraphNumber: block.paragraphNumber,
        blockNumber: block.blockNumber,
        text: block.text,
        result: cardView.result,
        focusFinding: cardView.finding,
      },
    ]);
    setCard(null);
  }, [cardView, stageFindings]);

  const handleSendFindings = useCallback(
    (items: readonly ElevatedParagraphItem[]) => {
      stageFindings(
        items.map((item) => ({
          paragraphNumber: item.block.paragraphNumber,
          blockNumber: item.block.blockNumber,
          text: item.block.text,
          result: item.result,
        })),
      );
      handleCloseBubble();
    },
    [stageFindings, handleCloseBubble],
  );

  const handlePopoverIgnore = useCallback(() => {
    if (!cardView) return;
    documentCheck.ignore(cardView.blockId, cardView.finding.id);
    setCard(null);
  }, [cardView, documentCheck]);

  const handleIgnoreFindings = useCallback(
    (items: readonly ElevatedParagraphItem[]) => {
      if (items.length === 0) return;
      documentCheck.ignoreAll(items.map((item) => item.block.blockId));
      setListView((current) => (current.band ? { ...current, band: null } : current));
    },
    [documentCheck],
  );

  const handleIgnoreParagraph = useCallback(
    (blockId: string) => documentCheck.ignoreAll([blockId]),
    [documentCheck],
  );

  const handleRestoreIgnored = useCallback(() => {
    documentCheck.restoreAll();
  }, [documentCheck]);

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
        <AiCheckBubble
          detector={detector}
          documentCheck={documentCheck}
          elevated={elevated}
          pending={pending}
          highCount={highCount}
          moderateCount={moderateCount}
          ignoredCount={ignoredCount}
          showInText={showInText}
          onShowInTextChange={setShowInText}
          listView={listView}
          onListViewChange={setListView}
          onJumpToParagraph={handleJumpToParagraph}
          onSendFindings={handleSendFindings}
          onIgnoreFindings={handleIgnoreFindings}
          onIgnoreParagraph={handleIgnoreParagraph}
          onRestoreIgnored={handleRestoreIgnored}
          onOpenSettings={handleOpenSettings}
        />
      </div>
    ) : null;

  const popover = editor ? (
    <>
      <FindingHint
        editor={editor}
        view={card?.pinned ? null : cardView}
        cardRef={setHint}
        onAskAi={handlePopoverAskAi}
        onIgnore={handlePopoverIgnore}
      />
      {card?.pinned && cardView ? (
        <FindingPopover
          editor={editor}
          view={cardView}
          onAskAi={handlePopoverAskAi}
          onIgnore={handlePopoverIgnore}
          onClose={() => setCard(null)}
        />
      ) : null}
    </>
  ) : null;

  return {
    anchorRef,
    pillSegment,
    bubble,
    popover,
  };
}
