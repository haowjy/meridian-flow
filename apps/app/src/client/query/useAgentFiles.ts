import {
  type AgentFiles,
  type AgentLevel,
  type AgentsLevel,
  agentsLocationOf,
} from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";
import { keepPreviousData, type QueryClient, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  useAccountEpochSignal,
  useAccountId,
  useOptionalTreeLists,
} from "@/client/account/account-context";
import {
  listAgentFiles,
  readSavedAgentFile,
  readThreadAgent,
  readUpstreamAgentFile,
} from "@/client/api/agents-api";
import { HINT_BACKED_QUERY } from "./AppQueryProvider";
import { projectReadEnabled } from "./project-read-gate";
import { threadQueryKeys } from "./thread-query-keys";
import { agentCatalogQueryKey } from "./useAgentCatalog";
import { availableSkillsKey } from "./useAvailableSkills";
import { useProjectTreeViews } from "./useProjectTree";
import { invalidateAfterWrite } from "./when-read";

const AGENTS_SCHEMES = ["space", "home"] as const;

const agentFilesKey = (projectId: string) => ["projects", projectId, "agent-files"] as const;

export function useAgentFiles(projectId: string): AgentFiles | null {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const registry = useOptionalTreeLists();
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const project = trees.space.tree;
  const user = trees.home.tree;
  const files = useMemo(
    () =>
      [project, user]
        .flatMap((tree) =>
          (tree?.files() ?? []).flatMap((file) => {
            const scheme = tree === project ? "space" : "home";
            const at = agentsLocationOf(sourceAddress(scheme, file.path));
            return at ? [`${at.level}:${at.path}:${file.documentId}`] : [];
          }),
        )
        .sort()
        .join("|"),
    [project, user],
  );
  const query = useQuery({
    queryKey: [...agentFilesKey(projectId), accountId, files],
    queryFn: async ({ signal }) => {
      const readSignal = AbortSignal.any([accountSignal, signal]);
      // This key can name a local tree edit the server hasn't received yet.
      await Promise.all(
        [project?.list, user?.list].map(
          (list) => list && registry?.opened(list)?.whenSaved(readSignal),
        ),
      );
      readSignal.throwIfAborted();
      return listAgentFiles(readSignal, projectId);
    },
    enabled: projectReadEnabled(Boolean(projectId)),
    placeholderData: keepPreviousData,
    ...HINT_BACKED_QUERY,
  });
  return query.data ?? null;
}

export async function invalidateAgentReads(
  queryClient: QueryClient,
  projectId: string,
  accountId: string,
): Promise<void> {
  await Promise.all([
    invalidateAfterWrite(queryClient, { queryKey: agentFilesKey(projectId) }),
    invalidateAfterWrite(queryClient, { queryKey: availableSkillsKey }),
    queryClient.invalidateQueries({
      queryKey: threadQueryKeys.all,
      predicate: ({ queryKey }) => queryKey[2] === "agent" && queryKey[3] === accountId,
    }),
    queryClient.invalidateQueries({ queryKey: agentCatalogQueryKey(accountId, projectId) }),
    queryClient.invalidateQueries({ queryKey: agentCatalogQueryKey(accountId) }),
    queryClient.invalidateQueries({ queryKey: ["agent-upstream-file", accountId] }),
  ]);
}

export function latestAgentFiles(queryClient: QueryClient, projectId: string): AgentFiles | null {
  const [latest] = queryClient
    .getQueryCache()
    .findAll({ queryKey: agentFilesKey(projectId) })
    .filter((query) => query.state.data !== undefined)
    .sort((a, b) => b.state.dataUpdatedAt - a.state.dataUpdatedAt);
  return (latest?.state.data as AgentFiles | undefined) ?? null;
}

export function useSavedAgentFile(
  file: { projectId?: string; level: AgentLevel; path: string; saveId: string | null } | null,
) {
  const accountSignal = useAccountEpochSignal();
  const accountId = useAccountId();
  return useQuery({
    queryKey: ["agent-saved-file", accountId, file],
    queryFn: ({ signal }) =>
      readSavedAgentFile(
        AbortSignal.any([accountSignal, signal]),
        file ?? { level: "builtin", path: "" },
      ),
    enabled: file !== null,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useUpstreamAgentFile(
  file: { projectId?: string; level: AgentsLevel; path: string; commit?: string | null } | null,
) {
  const accountSignal = useAccountEpochSignal();
  const accountId = useAccountId();
  return useQuery({
    queryKey: ["agent-upstream-file", accountId, file],
    queryFn: ({ signal }) =>
      readUpstreamAgentFile(
        AbortSignal.any([accountSignal, signal]),
        file
          ? {
              level: file.level,
              path: file.path,
              projectId: file.level === "project" ? file.projectId : undefined,
            }
          : { level: "user", path: "" },
      ),
    enabled: file !== null,
    ...HINT_BACKED_QUERY,
  });
}

export function useThreadAgent(threadId: string | null) {
  const accountSignal = useAccountEpochSignal();
  const accountId = useAccountId();
  return useQuery({
    queryKey: [...threadQueryKeys.agent(threadId), accountId],
    queryFn: ({ signal }) =>
      readThreadAgent(AbortSignal.any([accountSignal, signal]), threadId ?? ""),
    enabled: threadId !== null,
    staleTime: 0,
  });
}
