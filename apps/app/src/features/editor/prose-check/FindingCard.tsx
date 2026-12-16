import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { editorChromeAttributes, getEditorChrome, hoverOwner } from "@/core/editor/chrome";
import {
  type FlaggedSpan,
  isParagraphFlagged,
  type ParagraphCheckResult,
} from "@/core/prose-check";
import { cn } from "@/lib/utils";
import {
  EditorPopover,
  manuscriptOverlay,
  useAnchorRect,
  useChromeSuppressed,
  useFadeHold,
  useHintPosition,
} from "../chrome";
import { touchedBlocks } from "./extract-blocks";
import {
  type FindingRef,
  proseCheckFindingAt,
  syncProseCheckDecorations,
} from "./ProseCheckExtension";
import {
  useDocumentCheck,
  useProseCheckBridge,
  useProseCheckViewKey,
  useStageFindings,
} from "./prose-check-bridge";
import { useShowInText } from "./useShowInText";

/** One underlined finding with the paragraph result it belongs to. */
export type FindingView = {
  blockId: string;
  result: ParagraphCheckResult;
  finding: FlaggedSpan;
};

type FindingActions = {
  onAskAi: () => void;
  onIgnore: () => void;
};

export function findingSelector(findingId: string): string {
  return `[data-prose-check-finding="${CSS.escape(findingId)}"]`;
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

type FindingCardHostProps = {
  editor: Editor | null;
  projectId: string | null;
  documentId: string;
  holderUri: string | null;
  cleanMode: boolean;
};

/** Owns underline decorations and the hover/pinned finding card lifecycle. */
export function FindingCardHost({
  editor,
  projectId,
  documentId,
  holderUri,
  cleanMode,
}: FindingCardHostProps) {
  const bridge = useProseCheckBridge();
  const viewKey = useProseCheckViewKey();
  const documentCheck = useDocumentCheck(viewKey);
  const [showInText] = useShowInText();
  const stageFindings = useStageFindings(projectId, documentId, holderUri);

  // Hovering an underline shows its card; a click, Alt+Enter, or bubble row jump pins it.
  const [card, setCard] = useState<(FindingRef & { pinned: boolean }) | null>(null);
  const cardStateRef = useRef(card);
  cardStateRef.current = card;
  const hintRef = useRef<HTMLDivElement | null>(null);
  const setHint = useCallback((element: HTMLDivElement | null) => {
    hintRef.current = element;
  }, []);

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

  // Allow bubble row jumps to open a pinned card directly.
  useEffect(
    () =>
      bridge.registerOpenCard((ref) => {
        setCard({ ...ref, pinned: true });
      }),
    [bridge],
  );

  useEffect(() => {
    if (!viewKey || !editor || editor.isDestroyed) return;
    syncProseCheckDecorations(editor, {
      marks,
      results: documentCheck.results,
      activeFindingId: card?.pinned ? card.findingId : null,
    });
  }, [editor, viewKey, marks, documentCheck.results, card?.pinned, card?.findingId]);

  // Dismiss the open card if the writer edits its paragraph.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !marks) return;
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return;
      const open = cardStateRef.current;
      if (open && touchedBlocks(transaction).has(open.blockId)) setCard(null);
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
    };
  }, [editor, marks]);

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
      show(ref, true);
    };
    view.dom.addEventListener("click", onClick);

    return () => {
      releaseHover?.();
      releaseKeymap?.();
      view.dom.removeEventListener("click", onClick);
    };
  }, [editor, marks]);

  const handleAskAi = useCallback(() => {
    if (!cardView) return;
    const block = bridge.blocksRef.current.find((b) => b.blockId === cardView.blockId);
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
  }, [bridge.blocksRef, cardView, stageFindings]);

  const handleIgnore = useCallback(() => {
    if (!cardView) return;
    documentCheck.ignore(cardView.blockId, cardView.finding.id);
    setCard(null);
  }, [cardView, documentCheck]);

  if (!editor) return null;

  return (
    <>
      <FindingHint
        editor={editor}
        view={card?.pinned ? null : cardView}
        cardRef={setHint}
        onAskAi={handleAskAi}
        onIgnore={handleIgnore}
      />
      {card?.pinned && cardView ? (
        <FindingPopover
          editor={editor}
          view={cardView}
          onAskAi={handleAskAi}
          onIgnore={handleIgnore}
          onClose={() => setCard(null)}
        />
      ) : null}
    </>
  );
}

/**
 * The card under a hovered underline. A hint, not a layer: opening a layer
 * closes the writer's open menus and forms, and a pointer passing over prose
 * must not do that. Marked as editor chrome so the pointer resting on it keeps
 * the hover answer.
 */
export function FindingHint({
  editor,
  view,
  cardRef,
  ...actions
}: FindingActions & {
  editor: Editor;
  view: FindingView | null;
  cardRef: (element: HTMLDivElement | null) => void;
}) {
  const suppressed = useChromeSuppressed(editor);
  const active = suppressed ? null : view;
  const shown = useFadeHold(active);
  const overlay = manuscriptOverlay(editor);
  const rect = useAnchorRect(editor, shown ? findingSelector(shown.finding.id) : null);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const attach = useCallback(
    (next: HTMLDivElement | null) => {
      setElement(next);
      cardRef(next);
    },
    [cardRef],
  );
  const position = useHintPosition(element, rect, overlay);
  const chrome = getEditorChrome(editor);

  if (!shown || !position || !overlay) return null;
  return createPortal(
    <div
      ref={attach}
      role="dialog"
      aria-label={t`AI check finding`}
      {...(chrome ? editorChromeAttributes(chrome) : {})}
      data-state={active ? "open" : "closed"}
      style={position}
      className="absolute z-40 flex w-[296px] max-w-[calc(100%-1rem)] flex-col gap-2 rounded-lg border border-border-subtle bg-card px-3 py-2.5 text-left shadow-float transition-opacity duration-100 data-[state=closed]:pointer-events-none data-[state=closed]:opacity-0"
    >
      <FindingCardBody view={shown} {...actions} />
    </div>,
    overlay,
  );
}

/** The card a click or Alt+Enter opens: a layer that takes focus and stays until dismissed. */
export function FindingPopover({
  editor,
  view,
  onClose,
  ...actions
}: FindingActions & { editor: Editor; view: FindingView; onClose: () => void }) {
  const selector = findingSelector(view.finding.id);
  const anchorRect = useCallback(() => {
    if (editor.isDestroyed) return null;
    return editor.view.dom.querySelector(selector)?.getBoundingClientRect() ?? null;
  }, [editor, selector]);

  return (
    <EditorPopover
      editor={editor}
      id="prose-check-finding"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      anchorRect={anchorRect}
      align="start"
      side="bottom"
      className="flex w-[296px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border-border-subtle bg-card px-3 py-2.5 text-left shadow-float"
    >
      <FindingCardBody view={view} {...actions} onClose={onClose} />
    </EditorPopover>
  );
}

function FindingCardBody({
  view,
  onAskAi,
  onIgnore,
  onClose,
}: FindingActions & { view: FindingView; onClose?: () => void }) {
  const meld = view.result.meld;
  const pct = meld?.percent ?? 0;
  const isHigh = meld?.band === "high";

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-foreground">{view.finding.label}</span>
        <span
          className={cn(
            "shrink-0 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
            isHigh ? "bg-destructive-tint text-cinnabar" : "bg-warning-tint text-warning-ink",
          )}
        >
          {pct}%
        </span>
      </div>

      {meld?.truncated ? (
        <p className="m-0 text-[11px] text-muted-foreground">
          <Trans>Only the start of this paragraph was checked.</Trans>
        </p>
      ) : null}

      <div className="flex items-center gap-1.5 pt-1">
        <Button size="xs" onClick={onAskAi}>
          <Trans>Ask AI</Trans>
        </Button>
        <Button variant="quiet" size="xs" onClick={onIgnore}>
          <Trans>Ignore</Trans>
        </Button>
        {onClose ? (
          <Button variant="quiet" size="xs" className="ml-auto" onClick={onClose}>
            <Trans>Close</Trans>
          </Button>
        ) : null}
      </div>
    </>
  );
}
