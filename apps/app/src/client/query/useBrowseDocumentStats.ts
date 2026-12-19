import {
  apiProjectDocumentStatsPath,
  type SpaceDocumentStat,
  type SpaceDocumentStatsResponse,
} from "@meridian/contracts/protocol";
import { type UseQueryResult, useQueries } from "@tanstack/react-query";
import { getJson } from "@/client/api/http-client";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";
import { useSpaceMounts } from "./useSpaceMounts";

type Stats = Record<string, SpaceDocumentStat>;

const EMPTY: Stats = {};

function mergeStats(results: UseQueryResult<SpaceDocumentStatsResponse>[]): Stats {
  const present = results.flatMap((result) => (result.data ? [result.data.stats] : []));
  if (present.length === 0) return EMPTY;
  return present.length === 1 ? (present[0] as Stats) : Object.assign({}, ...present);
}

/** Stats for every document Browse lists: the space's own files and the viewer's "Your files" mount. */
export function useBrowseDocumentStats(projectId: string, enabled: boolean): Stats {
  const { personal } = useSpaceMounts(projectId, { enabled });
  const personalMount = personal?.state === "attached" ? personal.mount : null;
  const spaceIds = personalMount ? [projectId, personalMount.targetSpaceId] : [projectId];
  return useQueries({
    queries: spaceIds.map((spaceId) => ({
      queryKey: projectQueryKeys.documentStats(spaceId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        getJson<SpaceDocumentStatsResponse>(apiProjectDocumentStatsPath(spaceId), { signal }),
      staleTime: 15_000,
      enabled: projectReadEnabled(Boolean(spaceId) && enabled),
    })),
    combine: mergeStats,
  });
}
