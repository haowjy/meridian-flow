import type { QueryClient } from "@tanstack/react-query";
import { threadQueryKeys } from "./thread-query-keys";
import { agentCatalogQueryKey } from "./useAgentCatalog";
import { availableSkillsKey } from "./useAvailableSkills";
import { invalidateAfterWrite } from "./when-read";

export const agentFilesKey = (projectId: string) => ["projects", projectId, "agent-files"] as const;

export async function invalidateAgentReads(
  queryClient: QueryClient,
  projectId: string,
  accountId: string,
  options: { upstream?: boolean; files?: boolean } = {},
): Promise<void> {
  const { upstream = true, files = true } = options;
  await Promise.all([
    ...(files ? [invalidateAfterWrite(queryClient, { queryKey: agentFilesKey(projectId) })] : []),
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
