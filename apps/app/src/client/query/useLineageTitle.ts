import { useQuery } from "@tanstack/react-query";
import { getContextLineage } from "@/client/api/projects-api";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { displayThreadTitle } from "@/lib/thread-title";
import { projectReadEnabled } from "./project-read-gate";

export type LineageKey = { rootThreadId: string } | { rootThreadRef: string };

export function useLineage(
  projectId: string | null,
  key: LineageKey | null,
): { title: string | null; rootThreadId: string; rootThreadRef: string | null } | null {
  const { threads } = useProjectThreads(projectId ?? "", { enabled: Boolean(projectId && key) });
  const live = key
    ? threads?.find((thread) =>
        "rootThreadId" in key
          ? thread.id === key.rootThreadId
          : thread.ref === key.rootThreadRef && thread.rootThreadId === thread.id,
      )
    : undefined;
  const rootThreadId = key && "rootThreadId" in key ? key.rootThreadId : null;
  const stored = useQuery({
    queryKey: ["projects", projectId, "lineage", rootThreadId],
    queryFn: ({ signal }) => getContextLineage(projectId as string, rootThreadId as string, signal),
    enabled: projectReadEnabled(Boolean(projectId && rootThreadId && threads && !live)),
    staleTime: 60_000,
    retry: false,
  });
  if (live)
    return {
      title: displayThreadTitle(live.title),
      rootThreadId: live.id,
      rootThreadRef: live.ref,
    };
  if (stored.data && rootThreadId)
    return {
      title: stored.data.title ? displayThreadTitle(stored.data.title) : null,
      rootThreadId,
      rootThreadRef: stored.data.rootThreadRef,
    };
  return null;
}

export function useLineageTitle(projectId: string | null, key: LineageKey | null): string | null {
  return useLineage(projectId, key)?.title ?? null;
}
