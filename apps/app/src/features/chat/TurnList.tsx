import { t } from "@lingui/core/macro";
import { isTerminalTurnStatus } from "@meridian/contracts/protocol";
import {
  type AssistantView,
  type BranchControls,
  branchControlsFor,
  type InheritedMark,
  isOptimisticTurnId,
  type TranscriptView,
  type ViewRow,
  type WriterText,
} from "@meridian/thread-client";
import { ArrowDownIcon } from "lucide-react";
import {
  type MutableRefObject,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { EditTarget } from "@/client/chat-submissions/composer-drafts";
import type { UserTurnRecovery } from "@/client/chat-submissions/presentation";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { useVirtualList } from "@/components/ui/virtual-list";
import { AssistantTurn } from "./AssistantTurn";
import { ChatColumn } from "./ChatColumn";
import { useChatSurfaceBottomInset } from "./ChatSurface";
import { readChatViewRecord, writeChatViewRecord } from "./chat-view-record";
import { CompactionDivider } from "./compaction/CompactionDivider";
import { HandoffBriefCard } from "./derivation/HandoffBriefCard";
import { ForkPointRule, InheritedSourceHeader } from "./derivation/InheritedMarks";
import type { InheritedView } from "./derivation/inherited-view";
import { ThreadReferenceChip } from "./derivation/ThreadReferenceChip";
import type { HandoffBrief } from "./derivation/useHandoffBrief";
import { DeliveryEventRows } from "./subagent/DeliveryEventRows";
import { QueuedControlRows } from "./thread-controls/QueuedControlRows";
import type { QueuedControl } from "./thread-controls/thread-controls";
import type { ThreadControls } from "./thread-controls/useThreadControls";
import { AppliedWriteModeNotice } from "./thread-controls/WriteModeNotice";
import { TurnCardDraftsProvider } from "./turn-card-drafts";
import { UserTurn } from "./UserTurn";
import { useChatFollowScroll } from "./useChatFollowScroll";
import type { ChatStop } from "./useChatStop";
import { useTurnRevealLanding } from "./useTurnRevealLanding";

export type TurnQueueControls = {
  remove: (turnId: string) => void;
  cancelQueue: () => void;
  sendNow: { available: boolean; busy: boolean; send: () => void };
};

export type TurnListInlineEdit = {
  target: EditTarget;
  renderEditor: () => ReactNode;
};

export type TurnListProps = {
  threadId: string;
  view: TranscriptView;
  historySettled: boolean;
  tailFollowRevision: number;
  ariaLabel: string;
  submissionRecoveryByTurnId?: ReadonlyMap<string, UserTurnRecovery>;
  controls?: ThreadControls | null;
  chatStop?: ChatStop | null;
  queue?: TurnQueueControls | null;
  brief?: HandoffBrief | null;
  inlineEdit?: TurnListInlineEdit | null;
  onEditMessage?: ((turnId: string) => void) | null;
  onEditCompaction?: ((turnId: string) => void) | null;
  onSwitchBranch?: ((targetTurnId: string) => void) | null;
  switchingBranch?: boolean;
  scrollToTurnRef?: MutableRefObject<((turnId: string) => void) | null>;
  isStandIn?: ((turnId: string) => boolean) | null;
  busy?: boolean;
  inherited?: InheritedView | null;
  hasOlderTurns?: boolean;
  loadingOlderTurns?: boolean;
  olderTurnsFailed?: boolean;
  onLoadOlderTurns?: (() => void) | null;
  threadUsage?: {
    inputTokens: number;
    cacheReadTokens: number;
    cacheReportedInputTokens: number;
    cacheReportedCalls: number;
    cacheWriteTokens: number;
    outputTokens: number;
    cacheResets: number;
  } | null;
};

type ListRow =
  | ViewRow
  | { kind: "older-failed" }
  | { kind: "queued-controls"; key: string; controls: readonly QueuedControl[] };

const QUEUED_CONTROLS_KEY = "queued-controls";
const SWITCHES_BEFORE_REPLY_KEY = "queued-controls-before-reply";
const OLDER_FAILED_KEY = "older-failed";
const NO_CONTROLS: readonly QueuedControl[] = [];

const ESTIMATED_TURN_HEIGHT = 160;
const TOP_INSET = 24;
const OLDER_LOAD_THRESHOLD_ITEMS = 8;

export function TurnList({
  threadId,
  view,
  historySettled,
  tailFollowRevision,
  ariaLabel,
  submissionRecoveryByTurnId,
  controls = null,
  chatStop = null,
  queue = null,
  brief = null,
  inlineEdit = null,
  onEditMessage = null,
  onEditCompaction = null,
  onSwitchBranch = null,
  switchingBranch = false,
  scrollToTurnRef,
  isStandIn = null,
  busy = false,
  inherited = null,
  hasOlderTurns = false,
  loadingOlderTurns = false,
  olderTurnsFailed = false,
  onLoadOlderTurns = null,
  threadUsage = null,
}: TurnListProps) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const bottomInset = useChatSurfaceBottomInset();
  const { rows } = view;
  const visibleTurns = useMemo(() => rows.map((row) => row.turn), [rows]);
  const lastAssistantIdx = findLastLocalAssistantIndex(rows);
  const usageAssistantIdx = busy ? findLatestLocalLiveAssistantIndex(rows) : lastAssistantIdx;
  const { lastQueuedTurnId, queuedCount } = useMemo(() => {
    const queued = rows.filter((row) => row.queued);
    return { lastQueuedTurnId: queued.at(-1)?.turn.id ?? null, queuedCount: queued.length };
  }, [rows]);
  const { beforeReply, tailControls } = useMemo(() => {
    const pending = controls?.queued ?? NO_CONTROLS;
    return {
      beforeReply: pending.filter((control) => control.awaitsRun),
      tailControls: pending.filter((control) => !control.awaitsRun),
    };
  }, [controls?.queued]);
  const showOlderFailed = Boolean(olderTurnsFailed && onLoadOlderTurns);
  const rowOffset = showOlderFailed ? 1 : 0;
  const { controlSlot } = view;
  const noticeAt = beforeReply.length ? rowOffset + controlSlot : -1;
  const listRows = useMemo<ListRow[]>(
    () => [
      ...(showOlderFailed ? [{ kind: "older-failed" as const }] : []),
      ...rows.slice(0, controlSlot),
      ...(beforeReply.length
        ? [
            {
              kind: "queued-controls" as const,
              key: SWITCHES_BEFORE_REPLY_KEY,
              controls: beforeReply,
            },
          ]
        : []),
      ...rows.slice(controlSlot),
      ...(tailControls.length
        ? [{ kind: "queued-controls" as const, key: QUEUED_CONTROLS_KEY, controls: tailControls }]
        : []),
    ],
    [showOlderFailed, beforeReply, tailControls, rows, controlSlot],
  );
  const listIndexOf = useCallback(
    (rowIdx: number) => rowIdx + rowOffset + (noticeAt >= 0 && rowIdx >= controlSlot ? 1 : 0),
    [rowOffset, noticeAt, controlSlot],
  );
  const rowIndexOf = useCallback(
    (listIdx: number) => listIdx - rowOffset - (noticeAt >= 0 && listIdx > noticeAt ? 1 : 0),
    [rowOffset, noticeAt],
  );
  const [restored] = useState(() => readChatViewRecord(threadId));
  const editTurnId = inlineEdit?.target.turnId;
  const editRowIdx = editTurnId ? rows.findIndex((row) => row.turn.id === editTurnId) : -1;
  const editListIdx = editRowIdx >= 0 ? listIndexOf(editRowIdx) : -1;
  // The inline edit Composer owns its in-flight uploads and focus; unmounting it on
  // scroll-out would abort them, so its row stays rendered wherever the viewport is.
  const pinnedIndices = useMemo(
    () => (editListIdx >= 0 ? [editListIdx] : undefined),
    [editListIdx],
  );
  const virtualizer = useVirtualList({
    count: listRows.length,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => ESTIMATED_TURN_HEIGHT,
    getItemKey: (index) => {
      const row = listRows[index];
      if (!row) return index;
      if (row.kind === "older-failed") return OLDER_FAILED_KEY;
      return row.kind === "queued-controls" ? row.key : row.renderKey;
    },
    overscan: 8,
    pinnedIndices,
    paddingStart: TOP_INSET,
    paddingEnd: bottomInset,
    initialMeasurementsCache: restored?.measurements,
    initialOffset: restored?.offset,
  });

  const { mode, currentMode, enterFollow, releaseFollow } = useChatFollowScroll({
    scrollRef: viewportRef,
    contentHeight: virtualizer.getTotalSize(),
    initialMode: restored?.mode,
  });

  useLayoutEffect(
    () => () => {
      const measurements = virtualizer.takeSnapshot();
      if (measurements.length === 0) return;
      writeChatViewRecord(threadId, {
        measurements,
        offset: virtualizer.scrollOffset ?? 0,
        mode: currentMode(),
      });
    },
    [currentMode, threadId, virtualizer],
  );

  // Anchor viewport position when older turns prepend above what the writer is reading.
  const prevFirstRowKeyRef = useRef<string | null>(null);
  const firstTurnRenderKey = rows[0]?.renderKey ?? null;
  useLayoutEffect(() => {
    const prevKey = prevFirstRowKeyRef.current;
    prevFirstRowKeyRef.current = firstTurnRenderKey;
    if (!prevKey || !firstTurnRenderKey || prevKey === firstTurnRenderKey) return;
    if (currentMode() === "follow") return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const movedToIndex = listRows.findIndex(
      (row) =>
        row.kind !== "older-failed" && row.kind !== "queued-controls" && row.renderKey === prevKey,
    );
    if (movedToIndex > rowOffset) {
      const addedCount = movedToIndex - rowOffset;
      viewport.scrollTop += addedCount * ESTIMATED_TURN_HEIGHT;
    }
  }, [currentMode, firstTurnRenderKey, listRows, rowOffset]);

  // Trigger progressive older-turns load when the writer scrolls near the top of loaded turns.
  const virtualItems = virtualizer.getVirtualItems();
  const firstVisibleIndex = virtualItems[0]?.index ?? Number.POSITIVE_INFINITY;
  useEffect(() => {
    if (!hasOlderTurns || loadingOlderTurns || olderTurnsFailed || !onLoadOlderTurns) return;
    const viewport = viewportRef.current;
    const underfilled =
      viewport !== null &&
      viewport.clientHeight > 0 &&
      viewport.scrollHeight <= viewport.clientHeight + ESTIMATED_TURN_HEIGHT;
    if (underfilled || (mode !== "follow" && firstVisibleIndex <= OLDER_LOAD_THRESHOLD_ITEMS)) {
      onLoadOlderTurns();
    }
  }, [
    firstVisibleIndex,
    hasOlderTurns,
    loadingOlderTurns,
    mode,
    olderTurnsFailed,
    onLoadOlderTurns,
  ]);

  useTurnRevealLanding({
    threadId,
    turns: visibleTurns,
    resolveTurnId: (turnId, subagentThreadId, subagentBlock) =>
      subagentThreadId && subagentBlock !== "card"
        ? (view.revealTurnByChildThreadId.get(subagentThreadId) ?? turnId)
        : turnId,
    historySettled: historySettled && !hasOlderTurns,
    onMissingTurn:
      hasOlderTurns && !loadingOlderTurns && !olderTurnsFailed ? onLoadOlderTurns : null,
    viewportRef,
    scrollToIndex: (index) => {
      releaseFollow();
      virtualizer.scrollToIndex(listIndexOf(index), { align: "center" });
    },
  });

  useEffect(() => {
    if (tailFollowRevision === 0) return;
    enterFollow();
  }, [tailFollowRevision, enterFollow]);

  useLayoutEffect(() => {
    if (!scrollToTurnRef) return;
    scrollToTurnRef.current = (turnId: string) => {
      const index = rows.findIndex((row) => row.turn.id === turnId);
      if (index < 0) return;
      releaseFollow();
      virtualizer.scrollToIndex(listIndexOf(index), { align: "center" });
    };
    return () => {
      scrollToTurnRef.current = null;
    };
  }, [listIndexOf, releaseFollow, rows, scrollToTurnRef, virtualizer]);

  const renderRow = useCallback(
    (row: ListRow, idx: number) => {
      if (row.kind === "older-failed") {
        return (
          <div data-older-turns-failed className="pb-[var(--chat-space-turn)]">
            <InlineErrorRow
              message={t`Couldn't load earlier turns.`}
              onRetry={onLoadOlderTurns ?? undefined}
            />
          </div>
        );
      }
      if (row.kind === "queued-controls") {
        const withdraw = controls?.withdraw;
        return (
          <QueuedControlRows
            controls={row.controls}
            onWithdraw={
              withdraw
                ? (control) => {
                    if (row.controls.length === 1)
                      viewportRef.current?.focus({ preventScroll: true });
                    withdraw(control);
                  }
                : undefined
            }
          />
        );
      }
      const rowIndex = rowIndexOf(idx);
      const local = !row.inherited;
      const writer = view.writer.get(row.turn.id);
      const items = view.items.get(row.turn.id);
      const queuedWriter = Boolean(writer && row.queued && local);
      const compaction = row.kind === "compaction" && local;
      const handoff = row.kind === "handoff-seed" && local;
      const assistant = Boolean(items && row.response);
      const settledLocalWriter = Boolean(
        writer &&
          local &&
          !row.queued &&
          row.turn.role === "user" &&
          row.turn.origin === "writer" &&
          row.turn.status === "complete" &&
          !isOptimisticTurnId(row.turn.id),
      );
      const editableCompaction = Boolean(
        compaction && isTerminalTurnStatus(row.turn.status) && !isOptimisticTurnId(row.turn.id),
      );
      const branchControls =
        local &&
        onSwitchBranch &&
        !row.queued &&
        !isOptimisticTurnId(row.turn.id) &&
        (writer || compaction)
          ? branchControlsFor(row.turn)
          : null;
      const isEditAnchor = inlineEdit?.target.turnId === row.turn.id;
      const dimmedForEdit = Boolean(
        inlineEdit &&
          !isEditAnchor &&
          inlineEdit.target.kind === "message" &&
          inlineEdit.target.batchTurnIds?.includes(row.turn.id),
      );
      return (
        <TranscriptRow
          row={row}
          items={items}
          writer={writer}
          threadId={threadId}
          submissionRecovery={local ? submissionRecoveryByTurnId?.get(row.turn.id) : undefined}
          queue={queuedWriter ? queue : null}
          lastQueued={queuedWriter && row.turn.id === lastQueuedTurnId}
          onEdit={settledLocalWriter ? onEditMessage : editableCompaction ? onEditCompaction : null}
          inlineEditor={isEditAnchor ? inlineEdit.renderEditor() : null}
          dimmedForEdit={dimmedForEdit}
          branchControls={branchControls}
          switchingBranch={switchingBranch}
          onSwitchBranch={branchControls ? onSwitchBranch : null}
          queuedCount={queuedWriter ? queuedCount : 0}
          isLatestAssistant={rowIndex === lastAssistantIdx}
          standIn={local && (isStandIn?.(row.turn.id) ?? false)}
          stopping={
            compaction && (chatStop?.status === "pending" || chatStop?.status === "stopping")
          }
          onStop={compaction ? chatStop?.stop : undefined}
          brief={handoff ? brief : null}
          briefQueued={
            handoff && busy && row.turn.status === "pending" && !brief?.canStop(row.turn)
          }
          owners={row.inherited ? (inherited?.owners ?? null) : null}
          threadUsage={
            assistant && local && usageAssistantIdx !== null && rowIndex === usageAssistantIdx
              ? threadUsage
              : null
          }
        />
      );
    },
    [
      brief,
      busy,
      chatStop,
      controls,
      inlineEdit,
      inherited?.owners,
      isStandIn,
      lastAssistantIdx,
      lastQueuedTurnId,
      onEditCompaction,
      onEditMessage,
      onLoadOlderTurns,
      onSwitchBranch,
      queue,
      queuedCount,
      rowIndexOf,
      submissionRecoveryByTurnId,
      switchingBranch,
      threadId,
      threadUsage,
      view.items,
      view.writer,
    ],
  );

  return (
    <div className="focus-ring-frame relative flex min-h-0 flex-1 flex-col">
      <div
        ref={viewportRef}
        role="log"
        aria-label={ariaLabel}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: transcript is a scroll region — focusable so keyboard users can scroll it (arrows/PageUp/Down).
        tabIndex={0}
        data-ring-on-frame=""
        className="chat-scroll-fade-bottom outline-none size-full min-h-0 min-w-0 overflow-y-auto overflow-x-hidden overscroll-contain [overflow-anchor:none]"
      >
        <ChatColumn>
          <TurnCardDraftsProvider threadId={threadId}>
            <ol
              aria-label={t`Chat turns`}
              data-chat-virtual-list
              data-settled-turn-count={visibleTurns.length}
              className="relative w-full list-none"
              style={{ height: virtualizer.getTotalSize() }}
            >
              {virtualItems.map((virtualItem) => {
                const row = listRows[virtualItem.index];
                if (!row) return null;
                const transcriptRow =
                  row.kind === "queued-controls" || row.kind === "older-failed" ? null : row;
                return (
                  <li
                    key={virtualItem.key}
                    data-index={virtualItem.index}
                    data-chat-turn-row={transcriptRow ? "settled" : row.kind}
                    data-chat-turn-role={transcriptRow?.turn.role}
                    data-chat-turn-kind={row.kind}
                    data-turn-id={
                      transcriptRow && (row.kind === "compaction" || row.kind === "handoff-seed")
                        ? transcriptRow.turn.id
                        : undefined
                    }
                    data-chat-turn-continues={transcriptRow?.continuing ? "" : undefined}
                    data-chat-turn-inherited={transcriptRow?.inherited ? "" : undefined}
                    ref={virtualizer.measureElement}
                    className="absolute inset-x-0 top-0"
                    style={{ transform: `translateY(${virtualItem.start}px)` }}
                  >
                    {renderRow(row, virtualItem.index)}
                  </li>
                );
              })}
            </ol>
          </TurnCardDraftsProvider>
        </ChatColumn>
      </div>

      <JumpToLatestButton
        hidden={mode === "follow"}
        bottomInset={bottomInset}
        onClick={enterFollow}
      />
    </div>
  );
}

function JumpToLatestButton({
  hidden,
  bottomInset,
  onClick,
}: {
  hidden: boolean;
  bottomInset: number;
  onClick: () => void;
}) {
  return (
    <div
      className="pointer-events-none absolute inset-x-0 flex justify-center transition-[opacity,translate] data-[hidden=true]:translate-y-full data-[hidden=true]:opacity-0"
      data-hidden={hidden}
      inert={hidden}
      style={{ bottom: bottomInset + 12 }}
    >
      <IconButton
        type="button"
        variant="secondary"
        size="sm"
        label={t`Scroll to latest`}
        onClick={onClick}
        className="pointer-events-auto rounded-full border border-border"
      >
        <ArrowDownIcon />
      </IconButton>
    </div>
  );
}

const TranscriptRow = memo(function TranscriptRow({
  row,
  items,
  writer,
  threadId,
  submissionRecovery,
  queue,
  lastQueued,
  queuedCount,
  onEdit,
  inlineEditor,
  dimmedForEdit,
  branchControls,
  switchingBranch,
  onSwitchBranch,
  isLatestAssistant,
  standIn,
  stopping,
  onStop,
  brief,
  briefQueued,
  owners,
  threadUsage,
}: {
  row: ViewRow;
  items?: AssistantView;
  writer?: WriterText;
  threadId: string;
  submissionRecovery?: UserTurnRecovery;
  queue?: TurnQueueControls | null;
  lastQueued: boolean;
  queuedCount: number;
  onEdit: ((turnId: string) => void) | null;
  inlineEditor: ReactNode;
  dimmedForEdit: boolean;
  branchControls: BranchControls | null;
  switchingBranch: boolean;
  onSwitchBranch: ((targetTurnId: string) => void) | null;
  isLatestAssistant: boolean;
  standIn: boolean;
  stopping: boolean;
  onStop?: () => void;
  brief?: HandoffBrief | null;
  briefQueued: boolean;
  owners: InheritedView["owners"] | null;
  threadUsage: TurnListProps["threadUsage"];
}) {
  const { turn } = row;
  let content: ReactNode;
  if (row.kind === "compaction") {
    content = (
      <CompactionDivider
        turn={turn}
        stopping={stopping}
        onStop={onStop}
        onEdit={onEdit}
        inlineEditor={inlineEditor}
        branchControls={branchControls}
        switchingBranch={switchingBranch}
        onSwitchBranch={onSwitchBranch}
      />
    );
  } else if (row.kind === "write-mode") {
    content = <AppliedWriteModeNotice turn={turn} />;
  } else if (row.kind === "thread-reference") {
    content = (
      <div data-thread-references className="flex flex-wrap gap-[var(--chat-space-inline)]">
        {row.references.map((reference) => (
          <ThreadReferenceChip key={reference.threadId} reference={reference} />
        ))}
      </div>
    );
  } else if (row.kind === "handoff-seed") {
    content = (
      <HandoffBriefCard
        turn={turn}
        latest={row.latest}
        stopping={brief?.stopping.has(turn.id) ?? false}
        queued={briefQueued}
        onStop={brief?.canStop(turn) ? brief.stop : undefined}
        onRetry={brief?.retry}
      />
    );
  } else if (row.kind === "delivery") {
    content = <DeliveryEventRows groups={row.deliveries} />;
  } else if (writer) {
    content = (
      <UserTurn
        threadId={row.inherited?.ownerThreadId ?? threadId}
        turn={turn}
        writer={writer}
        submissionRecovery={submissionRecovery}
        queued={row.queued}
        queueControls={queue}
        lastQueued={lastQueued}
        queuedCount={queuedCount}
        onEdit={onEdit}
        inlineEditor={inlineEditor}
        dimmedForEdit={dimmedForEdit}
        branchControls={branchControls}
        switchingBranch={switchingBranch}
        onSwitchBranch={onSwitchBranch}
      />
    );
  } else if (items && row.response) {
    content = (
      <AssistantTurn
        threadId={row.inherited?.ownerThreadId ?? threadId}
        turn={turn}
        view={items}
        response={row.response}
        threadUsage={threadUsage}
        deliveries={row.deliveries}
        isLatestAssistant={isLatestAssistant}
        movedPast={row.movedPast}
        continuesResponse={row.continuing}
        standIn={standIn}
      />
    );
  } else {
    content = null;
  }

  return row.inherited ? (
    <InheritedRow mark={row.inherited} owners={owners}>
      {content}
    </InheritedRow>
  ) : (
    content
  );
});

function InheritedRow({
  mark,
  owners,
  children,
}: {
  mark: InheritedMark;
  owners: InheritedView["owners"] | null;
  children: ReactNode;
}) {
  return (
    <div data-inherited-row>
      {mark.startsOwner ? (
        <InheritedSourceHeader
          ownerThreadId={mark.ownerThreadId}
          owner={owners?.get(mark.ownerThreadId) ?? null}
        />
      ) : null}
      {children}
      {mark.endsInherited ? <ForkPointRule /> : null}
    </div>
  );
}

function findLastLocalAssistantIndex(rows: readonly ViewRow[]): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!row || row.inherited) continue;
    if (row.turn.role === "assistant" && isTerminalTurnStatus(row.turn.status)) return i;
  }
  return -1;
}

function findLatestLocalLiveAssistantIndex(rows: readonly ViewRow[]): number | null {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (
      row &&
      !row.inherited &&
      row.turn.role === "assistant" &&
      !isTerminalTurnStatus(row.turn.status)
    )
      return i;
  }
  return null;
}
