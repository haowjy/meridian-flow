import {
  type AgentFiles,
  type AgentLevel,
  type AgentsLevel,
  agentsLocationOf,
} from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";
import {
  keepPreviousData,
  type QueryClient,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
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

export const agentFilesKey = (projectId: string) => ["projects", projectId, "agent-files"] as const;

const pendingWrites = new Map<string, number>();

export function hasPendingAgentWrite(projectId: string): boolean {
  return (pendingWrites.get(projectId) ?? 0) > 0;
}

export async function runAgentWrite<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  pendingWrites.set(projectId, (pendingWrites.get(projectId) ?? 0) + 1);
  try {
    return await fn();
  } finally {
    const next = (pendingWrites.get(projectId) ?? 1) - 1;
    if (next <= 0) pendingWrites.delete(projectId);
    else pendingWrites.set(projectId, next);
  }
}

export function useAgentFiles(projectId: string): AgentFiles | null {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const registry = useOptionalTreeLists();
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const project = trees.space.tree;
  const user = trees.home.tree;
  const treesRef = useRef({ project, user });
  treesRef.current = { project, user };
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
  const seenFilesRef = useRef<{ scope: string; files: string } | null>(null);
  const treesReady = project !== null && user !== null;
  useEffect(() => {
    if (!projectId || !treesReady) return;
    const scope = `${projectId}|${accountId}`;
    const prev = seenFilesRef.current;
    seenFilesRef.current = { scope, files };
    if (!prev || prev.scope !== scope || prev.files === files) return;
    if (hasPendingAgentWrite(projectId)) return;
    void queryClient.invalidateQueries({ queryKey: [...agentFilesKey(projectId), accountId] });
  }, [accountId, files, projectId, queryClient, treesReady]);

  const query = useQuery({
    queryKey: [...agentFilesKey(projectId), accountId],
    queryFn: async ({ signal }) => {
      const readSignal = AbortSignal.any([accountSignal, signal]);
      const { project: liveProject, user: liveUser } = treesRef.current;
      // Wait for local tree edits to reach the server before reading Agent files.
      await Promise.all(
        [liveProject?.list, liveUser?.list].map(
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
  options: { upstream?: boolean } = {},
): Promise<void> {
  const { upstream = true } = options;
  await Promise.all([
    invalidateAfterWrite(queryClient, { queryKey: agentFilesKey(projectId) }),
    invalidateAfterWrite(queryClient, { queryKey: availableSkillsKey }),
    queryClient.invalidateQueries({
      queryKey: threadQueryKeys.all,
      predicate: ({ queryKey }) => queryKey[2] === "agent" && queryKey[3] === accountId,
    }),
    queryClient.invalidateQueries({ queryKey: agentCatalogQueryKey(accountId, projectId) }),
    queryClient.invalidateQueries({ queryKey: agentCatalogQueryKey(accountId) }),
    ...(upstream
      ? [queryClient.invalidateQueries({ queryKey: ["agent-upstream-file", accountId] })]
      : []),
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
