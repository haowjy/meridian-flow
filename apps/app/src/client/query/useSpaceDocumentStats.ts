import {
  apiProjectDocumentStatsPath,
  type SpaceDocumentStat,
  type SpaceDocumentStatsResponse,
} from "@meridian/contracts/protocol";
import { useQuery } from "@tanstack/react-query";
import { getJson } from "@/client/api/http-client";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

const EMPTY: Record<string, SpaceDocumentStat> = {};

export function useSpaceDocumentStats(
  projectId: string | null | undefined,
  enabled = true,
): Record<string, SpaceDocumentStat> {
  const query = useQuery({
    queryKey: projectQueryKeys.documentStats(projectId ?? ""),
    queryFn: ({ signal }) =>
      getJson<SpaceDocumentStatsResponse>(apiProjectDocumentStatsPath(projectId as string), {
        signal,
      }),
    staleTime: 15_000,
    enabled: projectReadEnabled(Boolean(projectId) && enabled),
  });
  return query.data?.stats ?? EMPTY;
}
