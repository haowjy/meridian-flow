import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { editorChromeAttributes, getEditorChrome, hoverOwner } from "@/core/editor/chrome";
import {
  documentCheckSource,
  type FlaggedSpan,
  isParagraphFlagged,
  type ParagraphCheckResult,
} from "@/core/prose-check";
import { trackTelemetry } from "@/core/telemetry/telemetry-client";
import { useStageFindings } from "@/features/chat/stage-in-chat";
import { cn } from "@/lib/utils";
import {
  EditorPopover,
  manuscriptOverlay,
  useAnchorRect,
  useChromeSuppressed,
  useFadeHold,
  useHintPosition,
} from "../chrome";
import {
  type FindingRef,
  getProseCheckState,
  openFindingCard,
  proseCheckFindingAt,
} from "./ProseCheckExtension";
import { readEditorBlockOrigin } from "./ProseCheckRuntime";

/** One underlined finding with the paragraph result it belongs to. */
type FindingView = {
  blockId: string;
  result: ParagraphCheckResult;
  finding: FlaggedSpan;
};

type FindingActions = {
  onAskAi: () => void;
  onIgnore: () => void;
};

function findingSelector(findingId: string): string {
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
};

/** Renders the hover hint and pinned finding card from plugin state and the chrome kernel. */
export function FindingCardHost({
  editor,
  projectId,
  documentId,
  holderUri,
}: FindingCardHostProps) {
  const pluginState =
    useEditorState({
      editor,
      selector: ({ editor: current }) => getProseCheckState(current),
      equalityFn: Object.is,
    }) ?? null;
  const marks = pluginState?.marks ?? false;
  const results = pluginState?.results;
  const pinnedFinding = pluginState?.pinnedFinding ?? null;
  const stageFindings = useStageFindings(projectId, documentId, holderUri);

  const [hoverRef, setHoverRef] = useState<FindingRef | null>(null);
  const hintRef = useRef<HTMLDivElement | null>(null);
  const setHint = useCallback((element: HTMLDivElement | null) => {
    hintRef.current = element;
  }, []);

  const pinnedView = useMemo(
    () => (pinnedFinding && marks && results ? findingView(results, pinnedFinding) : null),
    [pinnedFinding, marks, results],
  );
  const hoverView = useMemo(
    () => (!pinnedView && hoverRef && marks && results ? findingView(results, hoverRef) : null),
    [pinnedView, hoverRef, marks, results],
  );
  const activeView = pinnedView ?? hoverView;

  // The kernel's hover lane opens the card after the editor's hover delay and
  // holds it while the pointer crosses from the underline into the card.
  useEffect(() => {
    if (!editor || editor.isDestroyed || !marks) return;
    const chrome = getEditorChrome(editor);
    const view = editor.view;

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
      onSettle: (ref) => setHoverRef(ref),
    });

    const releaseKeymap = chrome?.registerKeymap({
      id: "prose-check-finding",
      scope: "block",
      bindings: {
        "Alt-Enter": (state) => {
          const ref = proseCheckFindingAt(state);
          if (!ref) return false;
          setHoverRef(null);
          openFindingCard(editor, ref);
          return true;
        },
      },
    });

    const onClick = (event: MouseEvent) => {
      const ref = event.target instanceof Element ? findingRefOf(event.target) : null;
      if (!ref) return;
      event.stopPropagation();
      setHoverRef(null);
      openFindingCard(editor, ref);
    };
    view.dom.addEventListener("click", onClick);

    return () => {
      releaseHover?.();
      releaseKeymap?.();
      view.dom.removeEventListener("click", onClick);
      setHoverRef(null);
    };
  }, [editor, marks]);

  const closeCard = useCallback(() => {
    setHoverRef(null);
    if (editor) openFindingCard(editor, null);
  }, [editor]);

  const handleAskAi = useCallback(() => {
    if (!activeView || !editor) return;
    const block = getProseCheckState(editor)?.blocks.find((b) => b.blockId === activeView.blockId);
    if (!block) return;
    stageFindings([
      {
        paragraphNumber: block.paragraphNumber,
        blockNumber: block.blockNumber,
        text: block.text,
        result: activeView.result,
        focusFinding: activeView.finding,
      },
    ]);
    const originInfo = readEditorBlockOrigin(editor, activeView.blockId);
    trackTelemetry({
      event: "meld_action",
      properties: {
        action: "ask_ai",
        ...(activeView.result.meld?.band ? { band: activeView.result.meld.band } : {}),
        origin: originInfo.origin,
        ...(originInfo.model ? { originModel: originInfo.model } : {}),
      },
    });
    closeCard();
  }, [activeView, closeCard, editor, stageFindings]);

  const handleIgnore = useCallback(() => {
    if (!activeView) return;
    documentCheckSource.getSnapshot().ignore(activeView.blockId, activeView.finding.id);
    closeCard();
  }, [activeView, closeCard]);

  if (!editor) return null;

  return (
    <>
      <FindingHint
        editor={editor}
        view={hoverView}
        cardRef={setHint}
        onAskAi={handleAskAi}
        onIgnore={handleIgnore}
      />
      {pinnedView ? (
        <FindingPopover
          editor={editor}
          view={pinnedView}
          onAskAi={handleAskAi}
          onIgnore={handleIgnore}
          onClose={closeCard}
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
function FindingHint({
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
function FindingPopover({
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
