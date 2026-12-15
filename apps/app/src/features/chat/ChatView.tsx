import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { newDraftId } from "@meridian/contracts";
import { DEFAULT_AGENT_SLUG } from "@meridian/contracts/agents";
import type { Thread, ThreadLiveState, Turn, Work } from "@meridian/contracts/protocol";
import type { AiProviderId } from "@meridian/contracts/providers";
import {
  answeredControlIds,
  type HandBackResult,
  isHandoffSeed,
  NO_OVERRIDES,
  type PendingInboxItem,
  readCompactionFacts,
  readMcpChangeLog,
} from "@meridian/contracts/threads";
import type { AiWriteMode } from "@meridian/contracts/works";
import {
  type ChatCards,
  chatCards,
  composerDocFromHandedBack,
  hiddenWriterTurns,
  isAwaitingExecution,
  isBusy,
  normalizeTurns,
  refusedReplyEditableBatch,
  switchState,
  type TurnFacts,
  usageBlockedMessages,
  viewTranscript,
  waitingWriterMessages,
} from "@meridian/thread-client";
import { visibleTurns } from "@meridian/thread-client/sync";
import {
  type ReactNode,
  useCallback,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import { announce } from "@/client/announcements";
import { composerSessionDraft } from "@/client/chat-submissions/composer-drafts";
import { useMeridianAgent } from "@/client/copilot/MeridianCopilotProvider";
import { useChatState } from "@/client/query/chat-state";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useThreadAvailableSkills } from "@/client/query/useAvailableSkills";
import { useBillingBalance } from "@/client/query/useBilling";
import { useModelOptions } from "@/client/query/useModelOptions";
import { useProviders, useSetProviderRouting } from "@/client/query/useProviders";
import { useSetThreadSetup, useThreadSetup } from "@/client/query/useSetThreadOverrides";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useThreadSwapPreview } from "@/client/query/useThreadSwapPreview";
import { useTopChat } from "@/client/query/useTopChat";
import {
  useIsThreadPendingCreation,
  useRunStateSlice,
  useThreadActions,
  useThreadAsks,
  useThreadStore,
} from "@/client/stores";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import type { AgentChoice } from "@/features/agents/AgentPicker";
import type { ComposerAgentControlProps } from "@/features/agents/ComposerAgentControl";
import {
  boundAgentRow,
  creationAgentOf,
  isPickable,
  pickableAgents,
} from "@/features/agents/creation-agent";
import type { ComposerChatCommand, ComposerHandle } from "@/features/chat/composer";
import { useReferenceBrowserCatalog } from "@/features/editor/references/useReferenceBrowserCatalog";
import { LinkFollowDialog } from "@/features/links";
import { FolderMenuContext } from "@/features/project/context/FolderMenu";
import { useChatNavigation } from "@/features/project/routing/chat-navigation";
import { providerName } from "@/features/providers/provider-names";
import { displayThreadTitle } from "@/lib/thread-title";
import { prewarmMarkdownStreaming } from "@/rich-content/markdown-stream-service";
import { TranscriptLinkNavigationContext } from "@/rich-content/TranscriptReference";
import { AdaptiveSwapBanner, isSwapBannerVisible } from "./AdaptiveSwapBanner";
import { type ChatCardHandlers, ChatCardsProvider, sameChatCards } from "./ChatCards";
import { ChatComposer } from "./ChatComposer";
import { ChatContextNavigationProvider } from "./ChatContextNavigation";
import { ChatSurface } from "./ChatSurface";
import { useOpenChatThread } from "./ChatThreadNavigation";
import { chatLineageId } from "./chat-scratch-owner";
import { useControlTurnAnnouncements } from "./compaction/useControlTurnAnnouncements";
import { useRegisterChatComposer } from "./composer-insertion";
import { composerRun } from "./composer-run";
import {
  canDeriveFrom,
  type TurnDerivation,
  TurnDerivationProvider,
} from "./derivation/DeriveTurnActions";
import {
  type DerivationDeps,
  startDerivation,
  useDerivationStatus,
} from "./derivation/derive-conversation";
import { optimisticHandoffSeed } from "./derivation/handoff-seed";
import { optimisticForkPrefix, useInheritedView, useOlderTurns } from "./derivation/inherited-view";
import { useHandoffBrief } from "./derivation/useHandoffBrief";
import { InlineEditComposer } from "./InlineEditComposer";
import { McpChangeLogFooter, McpChangeLogHeader } from "./McpChangeLogChrome";
import { reportPersistedContractFailure } from "./persisted-contract-debug";
import { SubagentActivityProvider } from "./subagent/ActivityContext";
import { SubagentDisclosureProvider } from "./subagent/DisclosureStore";
import { SubagentStopScope } from "./subagent/SubagentStop";
import type { TurnListInlineEdit, TurnQueueControls } from "./TurnList";
import { TurnList } from "./TurnList";
import { activeChildren } from "./thread-activity";
import { useSwitchView } from "./thread-controls/useSwitchView";
import { useThreadControls } from "./thread-controls/useThreadControls";
import { useChatPaneDrop } from "./use-chat-pane-drop";
import { useChatCardAnnouncer } from "./useChatCardAnnouncer";
import { useChatLinkFollowing } from "./useChatLinkFollowing";
import { useChatStop } from "./useChatStop";
import { useChatSubmissions } from "./useChatSubmissions";
import { useChatThreadSession } from "./useChatThreadSession";
import { useCommittedEvent } from "./useCommittedEvent";
import { useHandBack } from "./useHandBack";
import { useLiveTurnAnnouncements } from "./useLiveTurnAnnouncements";
import { useMessageEdit } from "./useMessageEdit";
import { useQueueControls } from "./useQueueControls";
import { useReplyRetry } from "./useReplyRetry";
import { useSendNow } from "./useSendNow";
import { useShared } from "./useShared";
import { useThreadActivity } from "./useThreadActivity";
import { useThreadNavigationAnnounce } from "./useThreadNavigationAnnounce";
import { useThreadWorkProjections } from "./useThreadWorkProjections";

const NO_ITEMS: PendingInboxItem[] = [];
const NO_TURNS: Turn[] = [];

export type ChatViewProps = {
  threadId: string;
  projectId: string;
  activeThread?: Thread | null;
  snapshotWriteMode?: AiWriteMode;
  activeWork?: Work | null;
  snapshotLiveState?: ThreadLiveState | null;
  snapshotNextSeq?: string | null;
  historySettled: boolean;
  composerStrip?: ReactNode;
  active?: boolean;
};

export function ChatView({
  threadId,
  projectId,
  activeThread = null,
  snapshotWriteMode,
  activeWork = null,
  snapshotLiveState = null,
  historySettled,
  composerStrip,
  active = true,
}: ChatViewProps) {
  const actions = useThreadActions();
  useThreadWorkProjections({ threadId, projectId });
  const composerRef = useRef<ComposerHandle>(null);
  useRegisterChatComposer(threadId, composerRef);
  const accountId = useAccountId();
  const { canEditSpace } = useSpaceRole(projectId);
  const isSharedReadOnly =
    activeThread?.visibility === "space" && activeThread.userId !== accountId;
  const readOnlyChat = isSharedReadOnly || !canEditSpace;
  const mcpChangeLog = readMcpChangeLog(activeThread?.metadata);
  const isMcpChangeLog = mcpChangeLog !== null;
  const paneDrop = useChatPaneDrop({
    enabled: active && !readOnlyChat && !isMcpChangeLog,
    composerRef,
  });
  const chatSurfaceRef = useRef<HTMLDivElement>(null);
  const scrollToTurnRef = useRef<((turnId: string) => void) | null>(null);
  const [tailFollowRevision, requestTailFollow] = useReducer((value: number) => value + 1, 0);

  useLayoutEffect(() => {
    if (active) prewarmMarkdownStreaming();
  }, [active]);

  const controller = useMeridianAgent();
  const accountSignal = useAccountEpochSignal();
  const openThread = useOpenChatThread();
  const navigation = useChatNavigation();
  const pendingCreation = useIsThreadPendingCreation(threadId);
  const derivation = useDerivationStatus(threadId);
  const inheritedView = useInheritedView(activeThread, derivation?.inherited ?? null);
  const olderTurns = useOlderTurns(threadId);
  const storedTurns = useThreadStore((state) => {
    const cell = state.syncedByThread[threadId];
    return cell ? visibleTurns(cell) : NO_TURNS;
  });
  const threadUsage = useThreadStore(
    (state) => state.syncedByThread[threadId]?.threadUsage ?? null,
  );
  const brief = useHandoffBrief({ threadId, storedTurns });
  const { view: runState, history } = useRunStateSlice(threadId);
  const asks = useThreadAsks(threadId);
  const replyRetry = useReplyRetry({ threadId, storedTurns });
  const intent = derivation?.intent;
  const { localSeeds } = brief;
  const { standIns: replyStandIns, retried: retriedReplies, requestOf } = replyRetry;
  const isStandIn = useCallback((turnId: string) => requestOf(turnId) !== null, [requestOf]);
  const activity = useThreadActivity({
    threadId,
    seed: snapshotLiveState,
  });
  const runningSubagents = activeChildren(activity.activity);
  const runningBackgroundSubagents = runningSubagents.filter(
    (node) => node.deliveryMode === "background_notification",
  );
  const queuedWriterItems = useMemo(
    () => waitingWriterMessages(runState, asks.byId.values()),
    [asks, runState],
  );
  const queuedWriterTurnIds = useMemo(
    () => new Set(queuedWriterItems.map((item) => item.id)),
    [queuedWriterItems],
  );
  const hiddenTurnIds = useMemo(() => hiddenWriterTurns(runState), [runState]);
  const usageBlocked = usageBlockedMessages(runState).length > 0;
  const switchAwaitsRun = useMemo(
    () => switchState(runState)?.rows.some((row) => row.awaitsRun) ?? false,
    [runState],
  );
  const inheritedTranscript = inheritedView?.transcript ?? null;
  const opening = useMemo(
    () =>
      intent?.kind === "handoff" &&
      derivation?.state !== "failed" &&
      !storedTurns.some(isHandoffSeed)
        ? optimisticHandoffSeed({
            threadId,
            sourceThreadId: intent.sourceThreadId,
            sourceTitle: intent.sourceTitle,
            cutoffTurnId: intent.originTurnId,
            createdAt: intent.createdAt,
          })
        : null,
    [derivation?.state, intent, storedTurns, threadId],
  );
  const standIns = useMemo(() => [...localSeeds, ...replyStandIns], [localSeeds, replyStandIns]);
  const awaitingSubagents = runningBackgroundSubagents.length > 0;
  const turnFacts = useMemo<TurnFacts>(
    () => ({
      turns: storedTurns,
      opening,
      standIns,
      hidden: hiddenTurnIds,
      retried: retriedReplies,
    }),
    [hiddenTurnIds, opening, retriedReplies, standIns, storedTurns],
  );
  const normalized = useMemo(() => normalizeTurns(turnFacts), [turnFacts]);
  const { turns } = normalized;
  const latestAssistantTurn =
    [...turns]
      .reverse()
      .find((turn) => turn.role === "assistant" && replyRetry.requestOf(turn.id) === null) ?? null;
  const isStreaming = latestAssistantTurn?.status === "streaming";
  const { canStop: canStopSeed } = brief;
  const working = isBusy(runState) && !(isAwaitingExecution(runState) && usageBlocked);
  const run = useMemo(
    () => composerRun(turns.filter((turn) => !isHandoffSeed(turn) || canStopSeed(turn))),
    [canStopSeed, turns],
  );
  const running = run !== null || working;

  const pageTitle = activeThread?.title ? displayThreadTitle(activeThread.title) : t`New chat`;
  const listedChat = useTopChat(projectId, activeThread);
  const topChat = listedChat ?? { chatId: threadId, chatRef: null };
  const referenceCatalog = useReferenceBrowserCatalog({
    projectId,
    workId: activeWork?.id,
    label: t`Reference a file`,
    rootThreadId: chatLineageId({ thread: activeThread, work: activeWork }),
    chatThreadId: topChat.chatId,
  });
  const availableSkills = useThreadAvailableSkills(threadId);
  const settings = useSettingsNavigation();
  const receiveEditHandBack = useCommittedEvent(
    (requestId: string, handedBack: HandBackResult["handedBack"]) => {
      if (!handedBack.length) return;
      composerSessionDraft(accountId, { kind: "chat", id: threadId }).receiveHandBack(
        requestId,
        composerDocFromHandedBack(handedBack),
      );
    },
  );
  const messageEdit = useMessageEdit({
    threadId,
    accountId,
    turns,
    historySettled,
    composer: composerRef,
  });
  const submissions = useChatSubmissions(
    threadId,
    projectId,
    accountId,
    controller,
    actions,
    () => composerRef.current?.focus(),
    () => {
      navigation.forgetChat(threadId);
      void navigation.openNewChat({ replace: true });
    },
    {
      visible: active,
      leave: (moved) => {
        navigation.forgetChat(threadId);
        if (moved) void navigation.openNewChat({ replace: true });
        else if (navigation.display?.kind === "thread" && navigation.display.threadId === threadId)
          void navigation.openNewChat({ replace: true });
      },
    },
    receiveEditHandBack,
  );
  const answeredControls = useMemo(() => answeredControlIds(turns), [turns]);
  const switches = useSwitchView({
    threadId,
    projectId,
    writeMode:
      snapshotWriteMode ??
      activeThread?.effectiveAiWriteMode ??
      activeWork?.defaultAiWriteMode ??
      "direct",
    journal: submissions.switches,
    replyRunning: running,
  });
  const controls = useThreadControls({
    threadId,
    items: runState.record?.items ?? NO_ITEMS,
    version: runState.record?.version ?? null,
    history,
    answeredControlIds: answeredControls,
    switches,
    onHandedBack: receiveEditHandBack,
  });
  useControlTurnAnnouncements(turns);
  const { enqueue: enqueueControl } = controls;

  const handBack = useHandBack({ threadId, accountId });
  const runCompactCommand = useCommittedEvent((instructions: string | null) => {
    requestTailFollow();
    enqueueControl({
      kind: "compact",
      ...(instructions ? { instructions } : {}),
    });
  });
  const chatCommands = useMemo<readonly ComposerChatCommand[]>(
    () => [
      {
        slug: "compact",
        name: t`Summarize earlier messages`,
        description: t`Keep a summary of the conversation so far`,
        run: runCompactCommand,
      },
    ],
    [runCompactCommand],
  );
  const subagentStopScope = useMemo(() => ({ accountId }), [accountId]);
  const chatStop = useChatStop({ threadId, handBack });
  const queueControls = useQueueControls({ threadId, handBack });
  const sendNow = useSendNow(threadId);
  const { remove, cancelQueue } = queueControls;
  const { available: sendNowAvailable, busy: sendNowBusy, send: sendNowPress } = sendNow;
  const queue = useMemo<TurnQueueControls>(
    () => ({
      remove,
      cancelQueue,
      sendNow: { available: sendNowAvailable, busy: sendNowBusy, send: sendNowPress },
    }),
    [remove, cancelQueue, sendNowAvailable, sendNowBusy, sendNowPress],
  );
  const movingTurnIds = useMemo(
    () =>
      new Set(
        [...(submissions.presentation ?? [])].flatMap(([turnId, recovery]) =>
          recovery.moving ? [turnId] : [],
        ),
      ),
    [submissions.presentation],
  );
  const unavailable = useThreadStore(
    (state) => state.syncedByThread[threadId]?.unavailable ?? null,
  );
  const projectedFailureCards = useMemo(
    () =>
      chatCards({
        threadId,
        unavailable,
        turns: normalized,
        runState,
        handBack: [...handBack.unresolved, ...(sendNow.failed ? [sendNow.failed] : [])],
        retries: [...replyRetry.outcomes, ...brief.outcomes],
        briefStops: brief.stopFailures,
        controls: controls.queued,
        movingTurnIds,
        sends: new Map(
          [...(submissions.presentation ?? [])].flatMap(([id, row]) =>
            row.failure ? [[id, row.failure] as const] : [],
          ),
        ),
      }),
    [
      unavailable,
      brief.outcomes,
      brief.stopFailures,
      controls.queued,
      submissions.presentation,
      handBack.unresolved,
      movingTurnIds,
      replyRetry.outcomes,
      runState,
      sendNow.failed,
      threadId,
      normalized,
    ],
  );
  const sharedCards = useShared(projectedFailureCards.cards, sameChatCards);
  const sharedAnchoredTurnIds = useShared(projectedFailureCards.anchoredTurnIds, sameStringSet);
  const failureCards = useMemo<ChatCards>(
    () => ({ cards: sharedCards, anchoredTurnIds: sharedAnchoredTurnIds }),
    [sharedAnchoredTurnIds, sharedCards],
  );
  useChatCardAnnouncer(threadId, failureCards.cards, historySettled);
  const composerCards = useMemo(
    () => failureCards.cards.filter((card) => card.anchor === "composer"),
    [failureCards.cards],
  );
  const { retry: retryControl, withdraw: withdrawControl, queued: queuedControls } = controls;
  const { retry: retryReplyPress } = replyRetry;
  const { retry: retryBrief, stop: stopBrief } = brief;
  const { operation: handBackOperation } = handBack;
  const { retry: retrySendNow, dismiss: dismissSendNow } = sendNow;
  const { open: openSettings } = settings;
  const editMessageCard = useCommittedEvent((turnId: string) => {
    if (readOnlyChat) return;
    const failedTurn = turns.find((candidate) => candidate.id === turnId);
    if (!failedTurn) return;
    const batch = refusedReplyEditableBatch(turns, threadId, failedTurn);
    const first = batch[0];
    if (!first) return;
    messageEdit.startEditMessage(
      first.id,
      batch.map((item) => item.id),
    );
    scrollToTurnRef.current?.(first.id);
  });
  const retryReplyCard = useCommittedEvent((turnId: string) => {
    const turn = turns.find((candidate) => candidate.id === turnId);
    if (!turn) return;
    chatSurfaceRef.current
      ?.querySelector<HTMLElement>('[role="log"]')
      ?.focus({ preventScroll: true });
    requestTailFollow();
    retryReplyPress(turn);
  });
  const retryCompactionCard = useCommittedEvent((turnId: string) => {
    const turn = turns.find((candidate) => candidate.id === turnId);
    if (!turn) return;
    const instructions = readCompactionFacts(turn).instructions;
    requestTailFollow();
    enqueueControl(instructions ? { kind: "compact", instructions } : { kind: "compact" });
  });
  const retryLostCard = useCommittedEvent((turnId: string) => {
    const turn = turns.find((candidate) => candidate.id === turnId);
    if (!turn) return;
    if (isHandoffSeed(turn)) retryBrief(turn);
    else retryReplyPress(turn);
  });
  const retryBriefStopCard = useCommittedEvent((turnId: string) => stopBrief(turnId));
  const retryHandBackCard = useCommittedEvent((requestId: string) => {
    void handBackOperation.retry(requestId).then((outcome) => {
      if (outcome?.kind !== "confirmed" || outcome.result.handedBack.length === 0) return;
      announce(t`Moved to the message box`);
      requestAnimationFrame(() => composerRef.current?.focus());
    });
  });
  const dismissHandBackCard = useCommittedEvent((requestId: string) =>
    handBackOperation.dismiss(requestId),
  );
  const retrySendNowCard = useCommittedEvent(() => retrySendNow());
  const dismissSendNowCard = useCommittedEvent(() => dismissSendNow());
  const retryControlCard = useCommittedEvent((controlId: string) => retryControl(controlId));
  const stopControlCard = useCommittedEvent((controlId: string) => {
    const control = queuedControls.find((candidate) => candidate.id === controlId);
    if (control) withdrawControl(control);
  });
  const addUsageCard = useCommittedEvent(() => openSettings("usage"));
  const openAiAccountsCard = useCommittedEvent(() => openSettings("ai-accounts"));
  const billingBalance = useBillingBalance();
  const providerAccounts = useProviders().data;
  const setProviderRouting = useSetProviderRouting();
  const canStartFlowTurn = billingBalance.data?.canStartTurn ?? false;
  const canSwitchToFlowCredits = useCallback(
    (provider: AiProviderId) =>
      canStartFlowTurn &&
      providerAccounts?.find((item) => item.provider === provider)?.route === "api_key",
    [canStartFlowTurn, providerAccounts],
  );
  const switchToFlowCreditsCard = useCommittedEvent((turnId: string, provider: AiProviderId) => {
    setProviderRouting.mutate(
      { provider, route: "flow" },
      {
        onSuccess: () => retryReplyCard(turnId),
        onError: (error) => {
          notifyFailure({
            key: "byo-switch-flow",
            title: t`Couldn't switch to Flow credits`,
            detail: error instanceof Error ? error.message : String(error),
          });
        },
      },
    );
  });
  const usePausedApiKeyCard = useCommittedEvent((provider: AiProviderId) => {
    const name = providerName(provider);
    setProviderRouting.mutate(
      { provider, route: "api_key" },
      {
        onError: (error) => {
          notifyFailure({
            key: "byo-switch-api-key",
            title: t`Couldn't switch to your ${name} API key`,
            detail: error instanceof Error ? error.message : String(error),
          });
        },
      },
    );
  });

  const view = useMemo(
    () =>
      viewTranscript({
        normalized,
        inherited: inheritedTranscript,
        activity: { awaitingSubagents },
        queued: queuedWriterTurnIds,
        anchoredTurnIds: failureCards.anchoredTurnIds,
        switchAwaitsRun,
        onContractFailure: reportPersistedContractFailure,
      }),
    [
      awaitingSubagents,
      failureCards.anchoredTurnIds,
      inheritedTranscript,
      queuedWriterTurnIds,
      switchAwaitsRun,
      normalized,
    ],
  );

  const canDerive =
    canEditSpace &&
    canDeriveFrom({
      kind: activeThread?.kind ?? null,
      pendingCreation,
      canOpen: openThread !== null,
    });
  const { overrides, boundAgent, pendingAgent } = useThreadSetup(
    threadId,
    activeThread?.overrides ?? NO_OVERRIDES,
    {
      name: activeThread?.agentName ?? null,
      definitionRevisionId: activeThread?.agentDefinitionRevisionId ?? null,
    },
  );
  const latestNonQueuedTurnId =
    storedTurns.findLast((turn) => !queuedWriterTurnIds.has(turn.id) && turn.status === "complete")
      ?.id ?? null;
  const latestForkableTurnId =
    storedTurns.findLast(
      (turn) =>
        !queuedWriterTurnIds.has(turn.id) &&
        ((turn.role === "assistant" && isSettledTurnStatus(turn.status)) ||
          (turn.role === "compaction" && turn.status === "complete")),
    )?.id ?? null;
  const latestHandoffTurnId =
    storedTurns.findLast(
      (turn) =>
        !queuedWriterTurnIds.has(turn.id) &&
        ((turn.role === "assistant" && isSettledTurnStatus(turn.status)) ||
          (turn.role === "user" && turn.origin === "writer" && turn.status === "complete")),
    )?.id ?? null;
  const handoffCutoff = canDerive ? latestHandoffTurnId : null;
  const primaryChat = activeThread?.kind === "primary";
  const canEditSetup = primaryChat && !readOnlyChat && !isMcpChangeLog;
  const agentCatalog = useAgentCatalog(
    canEditSetup || isSharedReadOnly || isMcpChangeLog || handoffCutoff !== null,
    projectId,
  );
  const catalogAgents = agentCatalog.agents ?? [];
  const forkTurn = useCommittedEvent((originTurnId: string) => {
    if (!activeThread || !openThread) return;
    const pickFreshDefaultAgent = isSharedReadOnly || isMcpChangeLog;
    const pickable = pickFreshDefaultAgent ? pickableAgents(catalogAgents) : [];
    const selected = pickable.find((agent) => agent.slug === DEFAULT_AGENT_SLUG) ?? pickable[0];
    const agent = selected ? creationAgentOf(selected) : null;
    const deps: DerivationDeps = { accountId, accountSignal, threadActions: actions };
    const base = {
      projectId,
      sourceThreadId: threadId,
      sourceTitle: activeThread.title,
      workId: activeWork?.id ?? activeThread.workId,
      aiWriteMode: activeThread.aiWriteMode,
    };
    startDerivation(
      {
        ...base,
        kind: "fork",
        draftId: activeThread.draftId,
        originTurnId,
        agent,
        agentName: pickFreshDefaultAgent ? (agent?.name ?? null) : activeThread.agentName,
        overrides: pickFreshDefaultAgent ? NO_OVERRIDES : overrides,
      },
      {
        ...deps,
        source: activeThread,
        inherited: optimisticForkPrefix({
          source: activeThread,
          sourceInherited: inheritedView,
          localTurns: storedTurns,
          cutoffTurnId: originTurnId,
        }),
        open: openThread,
      },
    );
  });
  const handoffTurn = useCommittedEvent((originTurnId: string, choice: AgentChoice) => {
    if (!activeThread || !openThread) return;
    const deps: DerivationDeps = { accountId, accountSignal, threadActions: actions };
    const base = {
      projectId,
      sourceThreadId: threadId,
      sourceTitle: activeThread.title,
      workId: activeWork?.id ?? activeThread.workId,
      aiWriteMode: activeThread.aiWriteMode,
    };
    startDerivation(
      {
        ...base,
        kind: "handoff",
        draftId:
          activeWork && !activeWork.isNoWork && activeWork.draftId
            ? activeWork.draftId
            : newDraftId(),
        originTurnId,
        agent: choice.agent,
        agentName: choice.agent.name,
        overrides: choice.overrides,
      },
      { ...deps, source: activeThread, inherited: null, open: openThread },
    );
  });
  const turnDerivation = useMemo<TurnDerivation | null>(() => {
    if (!canDerive || !activeThread || !openThread) return null;
    return {
      projectId,
      sourceAgent: {
        name: activeThread.agentName,
        definitionRevisionId: activeThread.agentDefinitionRevisionId,
      },
      fork: forkTurn,
      handoff: handoffTurn,
    };
  }, [
    activeThread?.agentDefinitionRevisionId,
    activeThread?.agentName,
    canDerive,
    forkTurn,
    handoffTurn,
    openThread,
    projectId,
  ]);

  const forkFromLatest = useCommittedEvent(() => {
    if (latestForkableTurnId) forkTurn(latestForkableTurnId);
  });
  const handoffFromLatest = useCommittedEvent((choice: AgentChoice) => {
    if (handoffCutoff) handoffTurn(handoffCutoff, choice);
  });
  const setThreadSetup = useSetThreadSetup(threadId, projectId);
  const [swapCheckThreadId, setSwapCheckThreadId] = useState<string | null>(null);
  const requestSwapCheck = useCallback(() => setSwapCheckThreadId(threadId), [threadId]);
  const handleSetupChange = useCallback<typeof setThreadSetup>(
    (next) => {
      setSwapCheckThreadId(threadId);
      setThreadSetup(next);
    },
    [setThreadSetup, threadId],
  );
  const chatState = useChatState(projectId, threadId);
  const boundCatalogAgent = boundAgentRow(catalogAgents, boundAgent);
  const hasUsageBlockedCard = failureCards.cards.some((card) => card.action === "add_usage");
  const modelOptions = useModelOptions(hasUsageBlockedCard);
  const currentModelId =
    overrides.model ?? boundCatalogAgent?.model ?? modelOptions.data?.defaultModelId ?? null;
  const pausedByoProvider = currentModelId
    ? (modelOptions.data?.models.find((model) => model.id === currentModelId)?.pausedByoProvider ??
      null)
    : null;
  const cardHandlers = useMemo<ChatCardHandlers>(
    () => ({
      retryReply: retryReplyCard,
      editMessage: editMessageCard,
      tryAgainCompaction: retryCompactionCard,
      retryLost: retryLostCard,
      retryBriefStop: retryBriefStopCard,
      handBack: { retry: retryHandBackCard, dismiss: dismissHandBackCard },
      sendNow: { retry: retrySendNowCard, dismiss: dismissSendNowCard },
      control: { retry: retryControlCard, stop: stopControlCard },
      addUsage: addUsageCard,
      byo: {
        openAiAccounts: openAiAccountsCard,
        switchToFlowCredits: switchToFlowCreditsCard,
        usePausedApiKey: usePausedApiKeyCard,
        pausedByoProvider,
        canSwitchToFlowCredits,
        switchingToFlowCredits: setProviderRouting.isPending,
      },
    }),
    [
      addUsageCard,
      canSwitchToFlowCredits,
      dismissHandBackCard,
      dismissSendNowCard,
      editMessageCard,
      openAiAccountsCard,
      pausedByoProvider,
      retryBriefStopCard,
      retryCompactionCard,
      retryControlCard,
      retryHandBackCard,
      retryLostCard,
      retryReplyCard,
      retrySendNowCard,
      setProviderRouting.isPending,
      stopControlCard,
      switchToFlowCreditsCard,
      usePausedApiKeyCard,
    ],
  );
  const swapUiActive =
    swapCheckThreadId === threadId ||
    pendingAgent !== undefined ||
    overrides.model !== null ||
    overrides.effort !== null;
  const swapPreview = useThreadSwapPreview({
    threadId,
    enabled: canEditSetup && !running && latestNonQueuedTurnId !== null && swapUiActive,
    coldAt: chatState.coldAt,
    boundRevisionId: boundAgent.definitionRevisionId,
    candidate: {
      agent: pendingAgent,
      modelId: overrides.model,
      effort: overrides.effort,
    },
    turnKey: latestNonQueuedTurnId,
  });
  const swapCold = isSwapBannerVisible(swapPreview);
  const handleRevertWarmSetup = useCommittedEvent(
    (prev: NonNullable<NonNullable<typeof swapPreview>["previousWarmSetup"]>) => {
      const prevCatalogAgent = catalogAgents.find((agent) => agent.slug === prev.agentSlug);
      const prevDefaultModel = prevCatalogAgent?.model ?? null;
      const prevDefaultEffort =
        prevCatalogAgent?.modelDefaults?.find((entry) => entry.model === prev.modelId)?.effort ??
        prevCatalogAgent?.effort ??
        null;
      setThreadSetup({
        agent: {
          selection: {
            slug: prev.agentSlug,
            definitionRevisionId: prev.definitionRevisionId,
          },
          slug: prev.agentSlug,
          name: prev.agentName,
        },
        overrides: {
          model: prev.modelId === prevDefaultModel ? null : prev.modelId,
          effort: prev.effort === prevDefaultEffort ? null : prev.effort,
        },
      });
    },
  );
  const handleStartNewChatFromBanner = useCommittedEvent(() => {
    if (boundCatalogAgent && isPickable(boundCatalogAgent)) {
      handoffFromLatest({ agent: creationAgentOf(boundCatalogAgent), overrides });
    }
  });
  const composerAgent = useMemo<ComposerAgentControlProps>(
    () => ({
      mode: "chat",
      projectId,
      threadId,
      bound: boundAgent,
      overrides,
      cold: swapCold,
      onSetupChange: handleSetupChange,
      onHandoff: handoffCutoff ? handoffFromLatest : undefined,
      onPanelOpen: requestSwapCheck,
    }),
    [
      boundAgent,
      handleSetupChange,
      handoffCutoff,
      handoffFromLatest,
      overrides,
      requestSwapCheck,
      swapCold,
      projectId,
      threadId,
    ],
  );

  useThreadNavigationAnnounce(threadId, pageTitle, composerRef);

  useChatThreadSession({
    threadId,
    projectId,
    actions,
    isStreaming,
  });

  useLiveTurnAnnouncements(latestAssistantTurn, composerRef, chatSurfaceRef);

  const generating =
    isStreaming && (latestAssistantTurn?.writeMode ?? activeThread?.aiWriteMode) === "draft";
  const handleSubmit = useCommittedEvent(
    async (envelope: Parameters<typeof submissions.submit>[0]) => {
      replyRetry.clearRefused();
      const recorded = await submissions.submit(envelope);
      if (recorded) {
        requestTailFollow();
      }
      return recorded;
    },
  );
  const handleSubmitEdit = useCommittedEvent(
    async (envelope: Parameters<typeof submissions.submit>[0]) => {
      replyRetry.clearRefused();
      const target = messageEdit.target;
      if (!target) return false;
      if (target.kind === "compaction") {
        const instructions = envelope.text
          .trim()
          .replace(/^\/compact(?:\s+|$)/, "")
          .trim();
        requestTailFollow();
        enqueueControl({
          kind: "compact",
          editOfTurnId: target.turnId,
          ...(instructions ? { instructions } : {}),
        });
        messageEdit.finishEdit();
        return true;
      }
      const recorded = await submissions.submit(envelope, { editOfTurnId: target.turnId });
      if (recorded) {
        requestTailFollow();
      }
      return recorded;
    },
  );
  const inlineEdit = useMemo<TurnListInlineEdit | null>(() => {
    const target = readOnlyChat ? null : messageEdit.target;
    if (!target) return null;
    return {
      target,
      renderEditor: () => (
        <InlineEditComposer
          accountId={accountId}
          threadId={threadId}
          projectId={projectId}
          chatId={topChat.chatId}
          target={target}
          availableSkills={availableSkills.skills}
          referenceCatalog={referenceCatalog}
          onSubmit={handleSubmitEdit}
          onCancel={messageEdit.cancelEdit}
        />
      ),
    };
  }, [
    accountId,
    availableSkills.skills,
    handleSubmitEdit,
    messageEdit.cancelEdit,
    messageEdit.target,
    projectId,
    readOnlyChat,
    referenceCatalog,
    threadId,
    topChat.chatId,
  ]);

  const handleStop = useCommittedEvent(() => {
    if (run?.kind === "placeholder") brief.stop(run.turn.id);
    else chatStop.stop();
  });
  const handleWriteModeChange = useCommittedEvent(controls.switchWriteMode);

  const links = useChatLinkFollowing({ projectId, activeThread, activeWork, active });

  const { openDocument } = links;
  const folders = useMemo(
    () => ({ projectId, openDocument: (documentId: string) => void openDocument({ documentId }) }),
    [openDocument, projectId],
  );

  return (
    <ChatCardsProvider cards={failureCards.cards} handlers={cardHandlers}>
      <TranscriptLinkNavigationContext.Provider value={links.navigation}>
        <FolderMenuContext.Provider value={folders}>
          <ChatContextNavigationProvider
            onOpenContextUri={links.doors?.open}
            canOpenContextUri={links.doors?.canOpen}
          >
            <ChatSurface
              title={pageTitle}
              surfaceRef={chatSurfaceRef}
              header={
                mcpChangeLog ? (
                  <McpChangeLogHeader clientLabel={mcpChangeLog.clientLabel} />
                ) : undefined
              }
              drop={readOnlyChat || isMcpChangeLog ? undefined : paneDrop}
              footer={
                isSharedReadOnly ? (
                  <SharedChatReadOnlyBar
                    canEditSpace={canEditSpace}
                    canFork={Boolean(canDerive && latestForkableTurnId)}
                    onFork={forkFromLatest}
                  />
                ) : !canEditSpace ? (
                  <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-paper px-4 py-3 text-sm text-muted-foreground">
                    <Trans>Read-only space.</Trans>
                  </div>
                ) : isMcpChangeLog ? (
                  <McpChangeLogFooter
                    threadId={threadId}
                    projectId={projectId}
                    active={active}
                    activeWork={activeWork}
                    generating={generating}
                    writeMode={controls.writeMode}
                    onWriteModeChange={handleWriteModeChange}
                    composerStrip={composerStrip}
                    hasComposerCards={composerCards.length > 0}
                    canFork={Boolean(canDerive && latestForkableTurnId)}
                    onFork={forkFromLatest}
                  />
                ) : (
                  <ChatComposer
                    ref={composerRef}
                    threadId={threadId}
                    projectId={projectId}
                    accountId={accountId}
                    chatId={topChat.chatId}
                    active={active}
                    activeWork={activeWork}
                    agent={primaryChat ? composerAgent : null}
                    running={running}
                    stopStatus={chatStop.status}
                    generating={generating}
                    writeMode={controls.writeMode}
                    onWriteModeChange={handleWriteModeChange}
                    composerStrip={composerStrip}
                    swapBanner={
                      swapCold ? (
                        <AdaptiveSwapBanner
                          preview={swapPreview}
                          currentAgentSlug={boundCatalogAgent?.slug ?? null}
                          currentModelId={overrides.model ?? boundCatalogAgent?.model ?? null}
                          currentEffort={overrides.effort ?? boundCatalogAgent?.effort ?? null}
                          onRevert={handleRevertWarmSetup}
                          onOpenAiAccounts={openAiAccountsCard}
                          onStartNewChat={
                            handoffCutoff && boundCatalogAgent && isPickable(boundCatalogAgent)
                              ? handleStartNewChatFromBanner
                              : undefined
                          }
                        />
                      ) : undefined
                    }
                    availableSkills={availableSkills.skills}
                    referenceCatalog={referenceCatalog}
                    chatCommands={chatCommands}
                    hasComposerCards={composerCards.length > 0}
                    onSubmit={handleSubmit}
                    onStop={handleStop}
                  />
                )
              }
            >
              <TurnDerivationProvider value={turnDerivation}>
                <SubagentDisclosureProvider>
                  <SubagentActivityProvider nodes={activity.activity.children} turns={turns}>
                    <SubagentStopScope value={subagentStopScope}>
                      <div className="relative flex min-h-0 flex-1 flex-col">
                        <TurnList
                          threadId={threadId}
                          view={view}
                          historySettled={historySettled}
                          tailFollowRevision={tailFollowRevision}
                          ariaLabel={t`Chat`}
                          submissionRecoveryByTurnId={
                            readOnlyChat ? undefined : submissions.presentation
                          }
                          controls={readOnlyChat ? null : controls}
                          chatStop={readOnlyChat ? null : chatStop}
                          queue={readOnlyChat ? null : queue}
                          brief={readOnlyChat ? undefined : brief}
                          inlineEdit={inlineEdit}
                          onEditMessage={readOnlyChat ? null : messageEdit.startEditMessage}
                          onEditCompaction={readOnlyChat ? null : messageEdit.startEditCompaction}
                          onSwitchBranch={readOnlyChat ? null : handBack.switchTo}
                          switchingBranch={handBack.pendingBranchTargetTurnId !== null}
                          scrollToTurnRef={scrollToTurnRef}
                          isStandIn={isStandIn}
                          busy={running}
                          inherited={inheritedView}
                          hasOlderTurns={olderTurns.hasOlderTurns}
                          loadingOlderTurns={olderTurns.loading}
                          olderTurnsFailed={olderTurns.failed}
                          onLoadOlderTurns={olderTurns.loadMore}
                          threadUsage={threadUsage}
                        />
                      </div>
                    </SubagentStopScope>
                  </SubagentActivityProvider>
                </SubagentDisclosureProvider>
              </TurnDerivationProvider>
            </ChatSurface>
            <LinkFollowDialog {...links.dialog} />
          </ChatContextNavigationProvider>
        </FolderMenuContext.Provider>
      </TranscriptLinkNavigationContext.Provider>
    </ChatCardsProvider>
  );
}

function SharedChatReadOnlyBar({
  canEditSpace,
  canFork,
  onFork,
}: {
  canEditSpace: boolean;
  canFork: boolean;
  onFork: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-paper px-4 py-3 text-sm">
      <span className="text-muted-foreground">
        {canEditSpace ? (
          <Trans>Shared chat. Fork to continue in your own chat.</Trans>
        ) : (
          <Trans>Shared chat. Read-only.</Trans>
        )}
      </span>
      {canEditSpace ? (
        canFork ? (
          <Button type="button" size="sm" onClick={onFork}>
            <Trans>Fork to continue</Trans>
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="inline-flex">
                <Button type="button" size="sm" disabled>
                  <Trans>Fork to continue</Trans>
                </Button>
              </span>
            </TooltipTrigger>
            <TooltipContent side="top">
              <Trans>Nothing to fork yet</Trans>
            </TooltipContent>
          </Tooltip>
        )
      ) : null}
    </div>
  );
}

function isSettledTurnStatus(status: string): boolean {
  return status === "complete" || status === "error" || status === "cancelled";
}

function sameStringSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}
