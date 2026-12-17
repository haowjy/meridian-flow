import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Thread, Work } from "@meridian/contracts/protocol";
import { workLifecycleState } from "@meridian/contracts/works";
import { useRef } from "react";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import type { ContextRouteRequest } from "@/client/project-shell/project-route";
import { useIsChatRestoring } from "@/client/query/chat-commands";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useThreadSnapshotSync } from "@/client/query/useThreadSnapshotSync";
import { topChatOf } from "@/client/query/useTopChat";
import { useThreadActions } from "@/client/stores";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { ChatSurface as ChatFrame } from "@/features/chat/ChatSurface";
import { ChatView } from "@/features/chat/ChatView";
import { CreationComposer } from "@/features/chat/CreationComposer";
import type { ComposerHandle } from "@/features/chat/composer";
import {
  type DerivationDeps,
  derivationFailureCopy,
  retryDerivation,
  useDerivationResume,
  useDerivationStatus,
} from "@/features/chat/derivation/derive-conversation";
import { useChatPaneDrop } from "@/features/chat/use-chat-pane-drop";
import { useChatWriteTarget } from "@/features/chat/useChatWriteTarget";
import { useThreadActivity } from "@/features/chat/useThreadActivity";
import { ChatPaneNotice } from "@/features/draft-review/PageNotice";
import { useChatNavigation } from "../routing/chat-navigation";
import { EndedWorkNotice } from "../work/EndedWorkNotice";
import { ProjectChatContextNavigationProvider } from "./ProjectChatContextNavigationProvider";
import { ProjectOwnerNamesProvider } from "./ProjectOwnerNamesProvider";
import { SubagentPathRow } from "./SubagentPathRow";

export type ChatScreenProps = {
  projectId: string;
  threadId: string | null;
  activeWork: Work | null;
  availableWorks: readonly Work[];
  onOpenContextTarget?: (target: ContextRouteRequest) => void;
  visible?: boolean;
};

export function ChatScreen({
  projectId,
  threadId,
  activeWork,
  availableWorks,
  onOpenContextTarget,
  visible = true,
}: ChatScreenProps) {
  const { threads: projectThreads } = useProjectThreads(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const { openChat, newChatFocusRequestId, consumeNewChatFocusRequest } = useChatNavigation();
  const derivationDeps = useDerivationDeps();
  const resumingDerivation = useDerivationResume(threadId, derivationDeps);
  const restoring = useIsChatRestoring(threadId);

  if (threadId === null) {
    if (!canEditSpace) {
      return (
        <ChatFrame title={t`Chat`}>
          <div className="grid h-full place-items-center px-6 text-center text-sm text-muted-foreground">
            <Trans>Read-only space. Select a shared chat to read.</Trans>
          </div>
        </ChatFrame>
      );
    }
    return (
      <NewChatScreen
        projectId={projectId}
        canEditSpace={canEditSpace}
        visible={visible}
        newChatFocusRequestId={newChatFocusRequestId}
        onNewChatFocusHandled={consumeNewChatFocusRequest}
      />
    );
  }

  if (restoring) return <ChatFrame title={t`Restoring chat…`}>{null}</ChatFrame>;
  if (resumingDerivation) return <ChatFrame title={t`New chat`}>{null}</ChatFrame>;

  return (
    <ChatScreenLoaded
      derivationDeps={derivationDeps}
      projectId={projectId}
      threadId={threadId}
      activeWork={activeWork}
      availableWorks={availableWorks}
      projectThreads={projectThreads ?? []}
      onSelectThread={openChat}
      onOpenContextTarget={onOpenContextTarget}
      visible={visible}
    />
  );
}

function NewChatScreen({
  projectId,
  canEditSpace,
  visible,
  newChatFocusRequestId,
  onNewChatFocusHandled,
}: {
  projectId: string;
  canEditSpace: boolean;
  visible: boolean;
  newChatFocusRequestId: number | null;
  onNewChatFocusHandled: (id: number) => void;
}) {
  const composerRef = useRef<ComposerHandle>(null);
  const paneDrop = useChatPaneDrop({ enabled: visible && canEditSpace, composerRef });
  return (
    <ChatFrame
      title={t`New chat`}
      drop={paneDrop}
      notice={<ChatPaneNotice projectId={projectId} />}
      footer={
        <CreationComposer
          ref={composerRef}
          projectId={projectId}
          newChatFocusRequestId={newChatFocusRequestId}
          onNewChatFocusHandled={onNewChatFocusHandled}
        />
      }
    >
      {null}
    </ChatFrame>
  );
}

function useDerivationDeps(): DerivationDeps {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const threadActions = useThreadActions();
  return { accountId, accountSignal, threadActions };
}

function ChatScreenLoaded({
  derivationDeps,
  projectId,
  threadId,
  activeWork,
  availableWorks,
  projectThreads,
  onSelectThread,
  onOpenContextTarget,
  visible,
}: {
  derivationDeps: DerivationDeps;
  projectId: string;
  threadId: string;
  activeWork: Work | null;
  availableWorks: readonly Work[];
  projectThreads: Thread[];
  onSelectThread: (threadId: string) => void;
  onOpenContextTarget?: (target: ContextRouteRequest) => void;
  visible: boolean;
}) {
  const {
    thread: snapshotThread,
    liveState: snapshotLiveState,
    nextSeq: snapshotNextSeq,
    snapshot,
    isError,
    settled: historySettled,
    refetch,
  } = useThreadSnapshotSync(threadId);
  const thread = projectThreads.find((t) => t.id === threadId) ?? snapshotThread;
  const writeTarget = useChatWriteTarget(thread);
  const ancestors = snapshot?.ancestors ?? [];
  const activity = useThreadActivity({
    threadId: thread?.parentThreadId ?? threadId,
    seed: null,
  });
  const currentRun = activity.activity.children.find((node) => node.threadId === threadId);

  const isSubagent = thread?.kind === "subagent";
  const derivation = useDerivationStatus(threadId);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {isSubagent && thread ? (
        <SubagentPathRow
          subagent={thread}
          ancestors={ancestors}
          runStatus={
            thread.spawnStatus ?? (snapshotLiveState?.status.kind === "awake" ? "running" : null)
          }
          startedAt={currentRun?.runStartedAt}
          endedAt={currentRun?.runEndedAt}
          onOpenParent={onSelectThread}
        />
      ) : null}

      {derivation?.state === "failed" ? (
        <div className="border-b border-destructive/40 bg-card px-4 py-2" data-derivation-failed>
          <div className="mx-auto max-w-3xl">
            <InlineErrorRow
              message={derivation.failure?.message ?? derivationFailureCopy(derivation.intent.kind)}
              onRetry={
                derivation.failure?.retryable === false
                  ? undefined
                  : () => retryDerivation(threadId, derivationDeps)
              }
            />
          </div>
        </div>
      ) : null}

      {isError ? (
        <div className="border-b border-destructive/40 bg-card px-4 py-2">
          <div className="mx-auto max-w-3xl">
            <InlineErrorRow message={t`Couldn't load`} onRetry={refetch} />
          </div>
        </div>
      ) : null}

      <div className="min-h-0 flex-1">
        <ProjectChatContextNavigationProvider
          projectId={projectId}
          activeWork={activeWork}
          availableWorks={availableWorks}
          rootThreadId={thread?.rootThreadId ?? null}
          draftId={activeWork ? writeTarget.draftId : null}
          chat={topChatOf(thread, projectThreads)}
          onOpenContextTarget={onOpenContextTarget}
        >
          <ProjectOwnerNamesProvider
            projectId={projectId}
            workHandle={activeWork?.handle ?? undefined}
          >
            <ChatView
              threadId={threadId}
              projectId={projectId}
              activeThread={thread}
              activeWork={activeWork}
              snapshotLiveState={snapshotLiveState}
              snapshotNextSeq={snapshotNextSeq}
              historySettled={historySettled}
              active={visible}
              composerStrip={
                activeWork && workLifecycleState(activeWork) !== "active" ? (
                  <EndedWorkNotice projectId={projectId} work={activeWork} variant="strip" />
                ) : undefined
              }
              key={`${projectId}:${threadId}`}
            />
          </ProjectOwnerNamesProvider>
        </ProjectChatContextNavigationProvider>
      </div>
    </div>
  );
}
