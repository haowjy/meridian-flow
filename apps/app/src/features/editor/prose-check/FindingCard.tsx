import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Editor } from "@tiptap/core";
import { useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { editorChromeAttributes, getEditorChrome } from "@/core/editor/chrome";
import { type FlaggedSpan, MELD_MODEL_SPEC, type ParagraphCheckResult } from "@/core/prose-check";
import { cn } from "@/lib/utils";
import {
  EditorPopover,
  manuscriptOverlay,
  useAnchorRect,
  useChromeSuppressed,
  useFadeHold,
  useHintPosition,
} from "../chrome";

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
  const skipReturnFocus = useRef(false);
  const selector = findingSelector(view.finding.id);
  const anchorRect = useCallback(() => {
    if (editor.isDestroyed) return null;
    return editor.view.dom.querySelector(selector)?.getBoundingClientRect() ?? null;
  }, [editor, selector]);
  const handleAskAi = useCallback(() => {
    skipReturnFocus.current = true;
    actions.onAskAi();
  }, [actions]);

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
      returnFocus={() => {
        if (skipReturnFocus.current) {
          skipReturnFocus.current = false;
          return;
        }
        editor.commands.focus();
      }}
      className="flex w-[296px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border-border-subtle bg-card px-3 py-2.5 text-left shadow-float"
    >
      <FindingCardBody view={view} {...actions} onAskAi={handleAskAi} onClose={onClose} />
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
  const pct = Math.round((meld?.pAi ?? 0) * 100);
  const isHigh = meld?.band === "high";
  const isShortTruncated = Boolean(
    meld?.truncated && meld.maxTokens <= MELD_MODEL_SPEC.maxTokensCpu,
  );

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

      {isShortTruncated ? (
        <p className="m-0 text-[11px] text-muted-foreground">
          <Trans>Only the first ~200 words were checked.</Trans>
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
