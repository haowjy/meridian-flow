import type { SpacePropertySuggestions } from "@meridian/contracts";
import { useQuery } from "@tanstack/react-query";
import { fetchSpacePropertySuggestions } from "@/client/api/document-properties-api";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

const EMPTY_SUGGESTIONS: SpacePropertySuggestions = { keys: [], listValues: [] };

export function useSpacePropertySuggestions(projectId: string | null | undefined, enabled = true) {
  const query = useQuery({
    queryKey: projectQueryKeys.propertySuggestions(projectId ?? ""),
    queryFn: ({ signal }) => fetchSpacePropertySuggestions(projectId as string, signal),
    staleTime: 30_000,
    enabled: Boolean(projectId) && projectReadEnabled(enabled),
  });
  return query.data ?? EMPTY_SUGGESTIONS;
}
