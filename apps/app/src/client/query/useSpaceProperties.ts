import type { SpaceProperties } from "@meridian/contracts";
import { useQuery } from "@tanstack/react-query";
import { fetchSpaceProperties } from "@/client/api/document-properties-api";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

const EMPTY: SpaceProperties = { keys: [], listValues: [], aliases: [] };

export function useSpaceProperties(projectId: string | null | undefined, enabled = true) {
  const query = useQuery({
    queryKey: projectQueryKeys.properties(projectId ?? ""),
    queryFn: ({ signal }) => fetchSpaceProperties(projectId as string, signal),
    staleTime: 5_000,
    enabled: Boolean(projectId) && projectReadEnabled(enabled),
  });
  return query.data ?? EMPTY;
}
