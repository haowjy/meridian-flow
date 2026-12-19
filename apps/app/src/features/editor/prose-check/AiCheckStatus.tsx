import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type FlaggedSpan, isParagraphFlagged, useLocalDetector } from "@/core/prose-check";
import { trackTelemetry } from "@/core/telemetry/telemetry-client";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { useStageFindings } from "@/features/chat/stage-in-chat";
import {
  AiCheckBubble,
  type ElevatedParagraphItem,
  type FindingListView,
  type PendingParagraphItem,
} from "./AiCheckBubble";
import { AiCheckPill } from "./AiCheckPill";
import { snippetForBlock, snippetForFinding, strongestFinding } from "./finding-snippets";
import { getProseCheckState, jumpToProseCheckTarget, openFindingCard } from "./ProseCheckExtension";
import { readEditorBlockOrigin, useDocumentCheck } from "./ProseCheckRuntime";
import { useHoverOpen } from "./useHoverOpen";
import { useShowInText } from "./useShowInText";

type AiCheckStatusProps = {
  editor: Editor | null;
  projectId: string | null;
  documentId: string;
  holderUri: string | null;
  cleanMode: boolean;
};

/** Status-bar pill and hover/click summary bubble; owns all bubble UI state locally. */
export function AiCheckStatus({
  editor,
  projectId,
  documentId,
  holderUri,
  cleanMode,
}: AiCheckStatusProps) {
  const pluginState =
    useEditorState({
      editor,
      selector: ({ editor: current }) => getProseCheckState(current),
      equalityFn: Object.is,
    }) ?? null;
  const owned = pluginState !== null;
  const marks = pluginState?.marks ?? false;
  const blocks = pluginState?.blocks;
  const detector = useLocalDetector();
  const documentCheck = useDocumentCheck(owned);
  const [showInText, setShowInText] = useShowInText();
  const [listView, setListView] = useState<FindingListView>({ band: null, sort: "order" });
  const settingsNav = useSettingsNavigation();
  const stageFindings = useStageFindings(projectId, documentId, holderUri);

  const hover = useHoverOpen();
  const [pinned, setPinned] = useState(false);
  const anchorRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const bubbleOpen = hover.open || pinned;

  const closeBubble = useCallback(() => {
    setPinned(false);
    hover.closeNow();
  }, [hover.closeNow]);

  useEffect(() => {
    if (!bubbleOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (anchorRef.current?.contains(target)) return;
      closeBubble();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const focusInside = anchorRef.current?.contains(document.activeElement) ?? false;
      closeBubble();
      if (focusInside) triggerRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [bubbleOpen, closeBubble]);

  const { elevated, pending, highCount, moderateCount, ignoredCount } = useMemo(() => {
    const elevatedItems: ElevatedParagraphItem[] = [];
    const pendingItems: PendingParagraphItem[] = [];
    let high = 0;
    let moderate = 0;
    let ignored = 0;

    for (const block of blocks ?? []) {
      const result = documentCheck.results.get(block.blockId);
      if (!result) continue;
      if (result.status === "scoring" || result.status === "queued") {
        pendingItems.push({ block, status: result.status, snippet: snippetForBlock(block.text) });
        continue;
      }
      if (result.status === "scored" && result.ignoredCount > 0) ignored += 1;
      if (isParagraphFlagged(result)) {
        const band = result.meld.band === "high" ? "high" : "moderate";
        if (band === "high") high += 1;
        else moderate += 1;
        const top = strongestFinding(result.findings);
        elevatedItems.push({
          block,
          result,
          finding: top,
          snippet: top ? snippetForFinding(block.text, top) : snippetForBlock(block.text),
          pct: result.meld.percent,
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
  }, [blocks, documentCheck.results]);

  const handleTogglePin = useCallback(() => {
    setPinned((current) => {
      const next = !current;
      if (!next) hover.closeNow();
      return next;
    });
  }, [hover.closeNow]);

  const handleJumpToParagraph = useCallback(
    (blockId: string, finding?: FlaggedSpan) => {
      if (!editor || editor.isDestroyed) return;
      const openCard = Boolean(finding) && marks;
      if (openCard) closeBubble();
      jumpToProseCheckTarget(editor, blockId, {
        span: finding,
        focusEditor: !openCard,
        instant: openCard,
      });
      if (openCard && finding) {
        openFindingCard(editor, { blockId, findingId: finding.id });
      }
    },
    [closeBubble, editor, marks],
  );

  const handleSendFindings = useCallback(
    (items: readonly ElevatedParagraphItem[]) => {
      if (items.length === 0) return;
      stageFindings(
        items.map((item) => ({
          paragraphNumber: item.block.paragraphNumber,
          blockNumber: item.block.blockNumber,
          text: item.block.text,
          result: item.result,
        })),
      );
      const single = items.length === 1 ? items[0] : undefined;
      const singleOrigin = single ? readEditorBlockOrigin(editor, single.block.blockId) : undefined;
      trackTelemetry({
        event: "meld_action",
        properties: {
          action: "ask_ai_all",
          count: items.length,
          ...(single ? { band: single.band } : {}),
          ...(singleOrigin ? { origin: singleOrigin.origin } : {}),
          ...(singleOrigin?.model ? { originModel: singleOrigin.model } : {}),
        },
      });
      closeBubble();
    },
    [stageFindings, closeBubble, editor],
  );

  const handleIgnoreFindings = useCallback(
    (items: readonly ElevatedParagraphItem[]) => {
      if (items.length === 0) return;
      documentCheck.ignoreAll(items.map((item) => item.block.blockId));
      setListView((current) => (current.band ? { ...current, band: null } : current));
    },
    [documentCheck],
  );

  const handleIgnoreParagraph = useCallback(
    (blockId: string) => {
      documentCheck.ignoreAll([blockId]);
      setListView((current) => {
        if (
          (current.band === "high" && highCount <= 1) ||
          (current.band === "moderate" && moderateCount <= 1)
        ) {
          return { ...current, band: null };
        }
        return current;
      });
    },
    [documentCheck, highCount, moderateCount],
  );

  const handleOpenSettings = useCallback(() => {
    closeBubble();
    settingsNav.open("preferences");
  }, [closeBubble, settingsNav]);

  if (!owned || cleanMode || !detector || detector.state.kind === "unsupported") {
    return null;
  }

  return (
    <span
      ref={anchorRef}
      className="inline-flex items-center gap-2.5 not-last:after:h-3 not-last:after:w-px not-last:after:bg-border not-last:after:content-['']"
    >
      <AiCheckPill
        detector={detector}
        documentCheck={documentCheck}
        flaggedCount={elevated.length}
        highCount={highCount}
        expanded={bubbleOpen}
        triggerRef={triggerRef}
        onTogglePin={handleTogglePin}
        onPointerEnter={hover.openNow}
        onPointerLeave={hover.scheduleClose}
      />
      {bubbleOpen ? (
        <div
          className="absolute right-0 bottom-full pb-2 select-none"
          onPointerEnter={hover.openNow}
          onPointerLeave={hover.scheduleClose}
        >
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
            onRestoreIgnored={documentCheck.restoreAll}
            onOpenSettings={handleOpenSettings}
          />
        </div>
      ) : null}
    </span>
  );
}
