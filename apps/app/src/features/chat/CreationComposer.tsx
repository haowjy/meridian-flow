import { t } from "@lingui/core/macro";
import { DEFAULT_AGENT_SLUG } from "@meridian/contracts/agents";
import type { ThreadListItem } from "@meridian/contracts/protocol";
import { NO_OVERRIDES, type ThreadOverrides } from "@meridian/contracts/threads";
import { isWorkArchived, type Work } from "@meridian/contracts/works";
import { type Ref, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSharedAccountSettings } from "@/client/account/AccountSettingsProvider";
import { workClosedSentence } from "@/client/query/owner-fate-copy";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useSelectionAvailableSkills } from "@/client/query/useAvailableSkills";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { useWorks, workFromSnapshot } from "@/client/query/useWorks";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { pickableAgents } from "@/features/agents";
import { boundAgentRow, creationAgentOf } from "@/features/agents/creation-agent";
import { Composer, type ComposerHandle } from "@/features/chat/composer";
import { chatUploadPort } from "@/features/chat/composer/chat-upload-port";
import { useNewChatConnectionMarks } from "@/features/connections/NewChatConnectionMarks";
import { useReferenceBrowserCatalog } from "@/features/editor/references/useReferenceBrowserCatalog";
import { NewThreadComposerToolbar } from "@/features/project/chat/NewThreadComposerToolbar";
import { FolderMenuContext, type FolderMenuHost } from "@/features/project/context/FolderMenu";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { useShellTreeVersion } from "@/features/project/tree-version";
import { useWorkScope } from "@/features/project/use-work-scope";
import { DeletedChatCard } from "./DeletedChatCard";
import { useCreationComposer } from "./useCreationComposer";

function newestPrimaryThread(threads: ThreadListItem[] | null): ThreadListItem | null {
  let newest: ThreadListItem | null = null;
  for (const thread of threads ?? [])
    if (thread.kind === "primary" && (!newest || thread.createdAt > newest.createdAt))
      newest = thread;
  return newest;
}

export function CreationComposer({
  ref,
  projectId,
  newChatFocusRequestId = null,
  onNewChatFocusHandled,
}: {
  ref?: Ref<ComposerHandle>;
  projectId: string;
  newChatFocusRequestId?: number | null;
  onNewChatFocusHandled?: (id: number) => void;
}) {
  const creation = useCreationComposer(projectId);
  const composerRef = useRef<ComposerHandle | null>(null);
  const setComposerRef = useCallback(
    (handle: ComposerHandle | null) => {
      composerRef.current = handle;
      if (typeof ref === "function") ref(handle);
      else if (ref) ref.current = handle;
    },
    [ref],
  );
  useEffect(() => {
    if (newChatFocusRequestId == null) return;
    requestAnimationFrame(() => composerRef.current?.focus());
    onNewChatFocusHandled?.(newChatFocusRequestId);
  }, [newChatFocusRequestId, onNewChatFocusHandled]);
  const works = useWorks(projectId);
  const connectionMarks = useNewChatConnectionMarks(projectId);
  const agents = useAgentCatalog(true, projectId);
  const accountSettings = useSharedAccountSettings();
  const composerSetup = accountSettings.value.composerSetup;
  const rememberedOverrides = useCallback(
    (slug: string): ThreadOverrides => {
      const saved = composerSetup?.perAgent?.[slug];
      return {
        model: saved?.model ?? null,
        effort: saved?.effort ?? null,
      };
    },
    [composerSetup],
  );
  const persistComposerSetup = useCallback(
    (slug: string, nextOverrides: ThreadOverrides) => {
      const nextPerAgent = { ...(composerSetup?.perAgent ?? {}) };
      if (nextOverrides.model === null && nextOverrides.effort === null) {
        delete nextPerAgent[slug];
      } else {
        nextPerAgent[slug] = { model: nextOverrides.model, effort: nextOverrides.effort };
      }
      accountSettings.preference("composerSetup").change({
        lastAgentSlug: slug,
        perAgent: nextPerAgent,
      });
    },
    [accountSettings, composerSetup],
  );
  const choices = creation.choices;
  const pickable = pickableAgents(agents.agents ?? []);
  const { threads } = useProjectThreads(projectId);
  const newest = newestPrimaryThread(threads);
  const rememberedAgent = composerSetup?.lastAgentSlug
    ? (pickable.find((item) => item.slug === composerSetup.lastAgentSlug) ?? null)
    : null;
  const defaultAgent =
    rememberedAgent ??
    (newest &&
      boundAgentRow(pickable, {
        name: newest.agentName,
        definitionRevisionId: newest.agentDefinitionRevisionId,
      })) ??
    pickable.find((agent) => agent.slug === DEFAULT_AGENT_SLUG);
  const agent = choices?.agent ?? (defaultAgent ? creationAgentOf(defaultAgent) : null);
  const activeOverrides =
    choices?.overrides ?? (agent ? rememberedOverrides(agent.slug) : NO_OVERRIDES);
  const availableSkills = useSelectionAvailableSkills(agent?.selection ?? null, projectId);
  const scope = useWorkScope(projectId);
  const workId = choices?.workId ?? scope.workId;
  const selected = workId
    ? workFromSnapshot(
        works.noWork ? { works: works.works ?? [], noWork: works.noWork } : null,
        workId,
      )
    : null;
  const work = selected && (selected.isNoWork || !isWorkArchived(selected)) ? selected : null;
  const [uploadedDraftChatId, setUploadedDraftChatId] = useState<string | null>(null);
  const draftUploads = useMemo(
    () => ({
      port: {
        ...chatUploadPort,
        intake: async (...args: Parameters<typeof chatUploadPort.intake>) => {
          const result = await chatUploadPort.intake(...args);
          setUploadedDraftChatId(creation.draft.chatId);
          return result;
        },
      },
      scope: { kind: "chat" as const, projectId, chatId: creation.draft.chatId },
      holder: creation.draft.key,
    }),
    [creation.draft.chatId, creation.draft.key, projectId],
  );
  const references = useReferenceBrowserCatalog({
    projectId,
    workId: work?.id,
    label: t`Reference a file`,
    chatThreadId: uploadedDraftChatId === creation.draft.chatId ? creation.draft.chatId : null,
  });
  const openDocument = useOpenInEditor(projectId);
  const folders = useMemo<FolderMenuHost>(
    () => ({
      projectId,
      openDocument: (documentId) => void openDocument({ documentId }),
    }),
    [openDocument, projectId],
  );
  const writeMode = choices?.aiWriteMode ?? work?.defaultAiWriteMode ?? "direct";
  const shell = useShellTreeVersion();
  const shownDraft = (work: Work) =>
    shell?.work?.id === work.id && shell.showing === "draft" ? shell.draftId : work.draftId;
  const context =
    agent && work
      ? {
          workId: work.id,
          workAiWriteMode: work.defaultAiWriteMode,
          workDraftId: work.isNoWork ? null : shownDraft(work),
          ...(choices?.aiWriteMode ? { aiWriteMode: choices.aiWriteMode } : {}),
          agent,
          overrides: activeOverrides,
        }
      : undefined;
  const unavailableWork =
    (works.status === "ready" || works.status === "empty") && workId !== null && !work;
  const catalogAgent = agents.agents?.find((item) => item.slug === agent?.selection.slug);
  const unavailableAgent =
    (agents.status === "ready" || agents.status === "empty") &&
    (!catalogAgent || catalogAgent.unavailableReasons.length > 0);
  const unavailableChoice = unavailableWork || unavailableAgent;
  const unavailableMessage = !unavailableChoice
    ? null
    : unavailableWork
      ? selected && isWorkArchived(selected)
        ? workClosedSentence("work_archived")
        : t`Selected Work unavailable`
      : t`Selected Agent unavailable`;
  const worksReady = works.status === "ready" || works.status === "empty";
  const agentsReady = agents.status === "ready" || agents.status === "empty";
  const choicesReady = worksReady && agentsReady && !unavailableChoice;
  return (
    <FolderMenuContext.Provider value={folders}>
      <Composer
        cards={
          creation.draft.notices.length > 0 || connectionMarks ? (
            <>
              {creation.draft.notices.map((notice) => (
                <DeletedChatCard
                  key={notice.threadId}
                  notice={notice}
                  onDismiss={() => creation.draft.dismissNotice(notice.threadId)}
                />
              ))}
              {connectionMarks}
            </>
          ) : undefined
        }
        key={creation.draft.key}
        initialDraft={creation.draft.normalDraft}
        externalChange={creation.draft.externalChange}
        ref={setComposerRef}
        autoFocus={false}
        onSubmit={async (envelope) => {
          if (!choicesReady || !context) return false;
          const sent = creation.submit(envelope, context);
          if (sent && context.agent.slug !== composerSetup?.lastAgentSlug) {
            persistComposerSetup(context.agent.slug, context.overrides);
          }
          return sent;
        }}
        onDraftChange={creation.draft.updateDraft}
        referenceCatalog={references}
        availableSkills={availableSkills.skills}
        onOpenReference={(reference) => {
          void openDocument({ documentId: reference.documentId, uri: reference.uri });
        }}
        uploads={draftUploads}
        submitDisabled={!choicesReady}
        submitDisabledReason={
          unavailableMessage ??
          (!worksReady
            ? t`Loading Works…`
            : !agentsReady
              ? agents.isError
                ? t`Couldn't load agents.`
                : t`Loading agents…`
              : undefined)
        }
        toolbarLeft={
          <NewThreadComposerToolbar
            projectId={projectId}
            work={selected}
            selectedWorkId={workId}
            works={works.works ?? []}
            noWork={works.noWork}
            worksStatus={works.isError ? "error" : worksReady ? "ready" : "loading"}
            agent={agent}
            overrides={activeOverrides}
            rememberedOverrides={rememberedOverrides}
            writeMode={writeMode}
            onAgentChange={(next) => {
              creation.updateChoices({ agent: next.agent, overrides: next.overrides });
              persistComposerSetup(next.agent.slug, next.overrides);
            }}
            onWorkChange={(selected) =>
              creation.updateChoices({ workId: selected.id, aiWriteMode: writeMode })
            }
            onWriteModeChange={(mode) => creation.updateChoices({ aiWriteMode: mode })}
            onRetryWorks={works.refetch}
          />
        }
      />
      {works.isError ? (
        <InlineErrorRow message={t`Work couldn’t load`} onRetry={works.refetch} />
      ) : null}
      {unavailableMessage ? (
        <p role="status" className="text-sm text-muted-foreground">
          {unavailableMessage}
        </p>
      ) : null}
    </FolderMenuContext.Provider>
  );
}
