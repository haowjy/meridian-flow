import { t } from "@lingui/core/macro";
import type { AgentCatalogItem } from "@meridian/contracts/agents";
import type { AccountSettings } from "@meridian/contracts/preferences";
import { NO_OVERRIDES, type ThreadOverrides } from "@meridian/contracts/threads";
import type { AiWriteMode, Work } from "@meridian/contracts/works";
import { useCallback } from "react";
import { useSharedAccountSettings } from "@/client/account/AccountSettingsProvider";
import { workClosedSentence } from "@/client/query/owner-fate-copy";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useWorks } from "@/client/query/useWorks";
import { workStateIn } from "@/client/query/work-state";
import type { CreationAgent, CreationChoices } from "@/features/agents/creation-agent";
import { type ShellTreeVersion, useShellTreeVersion } from "@/features/project/tree-version";
import { useWorkScope } from "@/features/project/use-work-scope";

type ComposerSetup = AccountSettings["composerSetup"];

type NewChatCreationContext = {
  workId: string;
  workAiWriteMode: AiWriteMode;
  workDraftId: string | null;
  aiWriteMode?: AiWriteMode;
  agent: CreationAgent | null;
  overrides: ThreadOverrides;
};

type ResolvedNewChatDefaults = {
  workId: string | null;
  selectedWork: Work | null;
  endedWork: Work | null;
  work: Work | null;
  agent: CreationAgent | null;
  overrides: ThreadOverrides;
  writeMode: AiWriteMode;
  context: NewChatCreationContext | undefined;
  worksReady: boolean;
  agentsReady: boolean;
  unavailableWork: boolean;
  unavailableAgent: boolean;
  unavailableChoice: boolean;
  unavailableMessage: string | null;
  ready: boolean;
};

function rememberedAgentOverrides(
  composerSetup: ComposerSetup | undefined,
  slug: string,
): ThreadOverrides {
  const saved = composerSetup?.perAgent?.[slug];
  return {
    model: saved?.model ?? null,
    effort: saved?.effort ?? null,
  };
}

function resolveNewChatDefaults(input: {
  agents: readonly AgentCatalogItem[] | null;
  agentsStatus: "disabled" | "loading" | "error" | "empty" | "ready";
  works: readonly Work[] | null;
  deletedWorks: readonly Work[];
  noWork: Work | null;
  worksStatus: "disabled" | "loading" | "error" | "empty" | "ready";
  scopeWorkId: string | null;
  composerSetup: ComposerSetup | undefined;
  shell: Pick<ShellTreeVersion, "work" | "showing" | "draftId"> | null;
  choices?: CreationChoices;
}): ResolvedNewChatDefaults {
  const {
    agents,
    agentsStatus,
    works,
    deletedWorks,
    noWork,
    worksStatus,
    scopeWorkId,
    composerSetup,
    shell,
    choices,
  } = input;

  const agent = choices?.agent ?? null;
  const overrides =
    choices?.overrides ??
    (agent ? rememberedAgentOverrides(composerSetup, agent.slug) : NO_OVERRIDES);

  const workId = choices?.workId ?? scopeWorkId;
  const workState = workStateIn({ works, deleted: deletedWorks, noWork }, workId);
  const selectedWork = workState.kind === "unknown" ? null : workState.work;
  const endedWork = workState.kind === "ended" ? workState.work : null;
  const work = workState.kind === "active" ? workState.work : null;
  const writeMode = choices?.aiWriteMode ?? selectedWork?.defaultAiWriteMode ?? "direct";
  const shownDraftId = work
    ? shell?.work?.id === work.id && shell.showing === "draft"
      ? shell.draftId
      : work.draftId
    : null;

  const context: NewChatCreationContext | undefined = work
    ? {
        workId: work.id,
        workAiWriteMode: work.defaultAiWriteMode,
        workDraftId: work.isNoWork ? null : shownDraftId,
        ...(choices?.aiWriteMode ? { aiWriteMode: choices.aiWriteMode } : {}),
        agent,
        overrides,
      }
    : undefined;

  const worksReady = worksStatus === "ready" || worksStatus === "empty";
  const agentsReady = agentsStatus === "ready" || agentsStatus === "empty";
  const unavailableWork = worksReady && workId !== null && !work;
  const catalogAgent = agents?.find((item) => item.slug === agent?.selection.slug);
  const unavailableAgent =
    agent !== null && agentsReady && (!catalogAgent || catalogAgent.unavailableReasons.length > 0);
  const unavailableChoice = unavailableWork || unavailableAgent;
  const unavailableMessage = !unavailableChoice
    ? null
    : unavailableWork
      ? workState.kind === "ended"
        ? workClosedSentence(workState.deleted ? "work_deleted" : "work_archived")
        : t`Selected Work unavailable`
      : t`Selected Agent unavailable`;
  const ready = worksReady && (agent === null || agentsReady) && !unavailableChoice;

  return {
    workId,
    selectedWork,
    endedWork,
    work,
    agent,
    overrides,
    writeMode,
    context,
    worksReady,
    agentsReady,
    unavailableWork,
    unavailableAgent,
    unavailableChoice,
    unavailableMessage,
    ready,
  };
}

export function useNewChatDefaults(projectId: string | null, choices?: CreationChoices) {
  const enabled = Boolean(projectId);
  const works = useWorks(projectId ?? "", { enabled });
  const agents = useAgentCatalog(enabled, projectId ?? undefined);
  const scope = useWorkScope(projectId ?? "");
  const accountSettings = useSharedAccountSettings();
  const shell = useShellTreeVersion();
  const composerSetup = accountSettings.value.composerSetup;

  const rememberedOverrides = useCallback(
    (slug: string): ThreadOverrides => rememberedAgentOverrides(composerSetup, slug),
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
        perAgent: nextPerAgent,
      });
    },
    [accountSettings, composerSetup],
  );

  const resolved = resolveNewChatDefaults({
    agents: agents.agents,
    agentsStatus: agents.status,
    works: works.works,
    deletedWorks: works.deleted,
    noWork: works.noWork,
    worksStatus: works.status,
    scopeWorkId: scope.workId,
    composerSetup,
    shell,
    choices,
  });

  return {
    ...resolved,
    works,
    agents,
    scope,
    shell,
    rememberedOverrides,
    persistComposerSetup,
  };
}
