import { t } from "@lingui/core/macro";
import { type AgentCatalogItem, DEFAULT_AGENT_SLUG } from "@meridian/contracts/agents";
import type { AccountSettings } from "@meridian/contracts/preferences";
import type { ThreadListItem } from "@meridian/contracts/protocol";
import { NO_OVERRIDES, type ThreadOverrides } from "@meridian/contracts/threads";
import {
  type AiWriteMode,
  isWorkArchived,
  type Work,
  type WorksSnapshot,
} from "@meridian/contracts/works";
import { useCallback } from "react";
import { useSharedAccountSettings } from "@/client/account/AccountSettingsProvider";
import { workClosedSentence } from "@/client/query/owner-fate-copy";
import { useAgentCatalog } from "@/client/query/useAgentCatalog";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { useWorks, workFromSnapshot } from "@/client/query/useWorks";
import { pickableAgents } from "@/features/agents";
import {
  boundAgentRow,
  type CreationAgent,
  type CreationChoices,
  creationAgentOf,
} from "@/features/agents/creation-agent";
import { type ShellTreeVersion, useShellTreeVersion } from "@/features/project/tree-version";
import { useWorkScope } from "@/features/project/use-work-scope";

export type ComposerSetup = AccountSettings["composerSetup"];

export type NewChatCreationContext = {
  workId: string;
  workAiWriteMode: AiWriteMode;
  workDraftId: string | null;
  aiWriteMode?: AiWriteMode;
  agent: CreationAgent;
  overrides: ThreadOverrides;
};

export type ResolvedNewChatDefaults = {
  workId: string | null;
  selectedWork: Work | null;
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

export function newestPrimaryThread(
  threads: readonly ThreadListItem[] | null,
  workId?: string | null,
): ThreadListItem | null {
  let newest: ThreadListItem | null = null;
  for (const thread of threads ?? []) {
    if (thread.kind !== "primary") continue;
    if (workId !== undefined && thread.workId !== workId) continue;
    if (!newest || thread.createdAt > newest.createdAt) newest = thread;
  }
  return newest;
}

export function rememberedAgentOverrides(
  composerSetup: ComposerSetup | undefined,
  slug: string,
): ThreadOverrides {
  const saved = composerSetup?.perAgent?.[slug];
  return {
    model: saved?.model ?? null,
    effort: saved?.effort ?? null,
  };
}

export function resolveNewChatDefaults(input: {
  threads: readonly ThreadListItem[] | null;
  agents: readonly AgentCatalogItem[] | null;
  agentsStatus: "disabled" | "loading" | "error" | "empty" | "ready";
  worksSnapshot: Pick<WorksSnapshot, "works" | "noWork"> | null;
  worksStatus: "disabled" | "loading" | "error" | "empty" | "ready";
  scopeWorkId: string | null;
  composerSetup: ComposerSetup | undefined;
  shell: Pick<ShellTreeVersion, "work" | "showing" | "draftId"> | null;
  choices?: CreationChoices;
}): ResolvedNewChatDefaults {
  const {
    threads,
    agents,
    agentsStatus,
    worksSnapshot,
    worksStatus,
    scopeWorkId,
    composerSetup,
    shell,
    choices,
  } = input;

  const pickable = pickableAgents(agents ?? []);
  const newest = newestPrimaryThread(threads);
  const rememberedAgent = composerSetup?.lastAgentSlug
    ? (pickable.find((item) => item.slug === composerSetup.lastAgentSlug) ?? null)
    : null;
  const defaultAgentRow =
    rememberedAgent ??
    (newest &&
      boundAgentRow(pickable, {
        name: newest.agentName,
        definitionRevisionId: newest.agentDefinitionRevisionId,
      })) ??
    pickable.find((candidate) => candidate.slug === DEFAULT_AGENT_SLUG) ??
    null;

  const agent = choices?.agent ?? (defaultAgentRow ? creationAgentOf(defaultAgentRow) : null);
  const overrides =
    choices?.overrides ??
    (agent ? rememberedAgentOverrides(composerSetup, agent.slug) : NO_OVERRIDES);

  const workId = choices?.workId ?? scopeWorkId;
  const selectedWork = workId ? workFromSnapshot(worksSnapshot, workId) : null;
  const work =
    selectedWork && (selectedWork.isNoWork || !isWorkArchived(selectedWork)) ? selectedWork : null;
  const writeMode = choices?.aiWriteMode ?? work?.defaultAiWriteMode ?? "direct";
  const shownDraftId = work
    ? shell?.work?.id === work.id && shell.showing === "draft"
      ? shell.draftId
      : work.draftId
    : null;

  const context: NewChatCreationContext | undefined =
    agent && work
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
    agentsReady && (!catalogAgent || catalogAgent.unavailableReasons.length > 0);
  const unavailableChoice = unavailableWork || unavailableAgent;
  const unavailableMessage = !unavailableChoice
    ? null
    : unavailableWork
      ? selectedWork && isWorkArchived(selectedWork)
        ? workClosedSentence("work_archived")
        : t`Selected Work unavailable`
      : t`Selected Agent unavailable`;
  const ready = worksReady && agentsReady && !unavailableChoice;

  return {
    workId,
    selectedWork,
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
  const threadsQuery = useProjectThreads(projectId ?? "", { enabled });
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
        lastAgentSlug: slug,
        perAgent: nextPerAgent,
      });
    },
    [accountSettings, composerSetup],
  );

  const worksSnapshot = works.noWork ? { works: works.works ?? [], noWork: works.noWork } : null;
  const resolved = resolveNewChatDefaults({
    threads: threadsQuery.threads,
    agents: agents.agents,
    agentsStatus: agents.status,
    worksSnapshot,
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
    threads: threadsQuery.threads,
    threadsError: threadsQuery.isError,
    scope,
    shell,
    composerSetup,
    rememberedOverrides,
    persistComposerSetup,
  };
}
