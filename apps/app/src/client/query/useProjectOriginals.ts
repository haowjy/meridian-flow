import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import {
  type DocumentOriginalSummary,
  fetchProjectOriginals,
} from "@/client/api/document-originals-api";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

const EMPTY: ReadonlyMap<string, DocumentOriginalSummary> = new Map();

export function useProjectOriginals(
  projectId: string | null | undefined,
  enabled = true,
): ReadonlyMap<string, DocumentOriginalSummary> {
  const query = useQuery({
    queryKey: projectQueryKeys.originals(projectId ?? ""),
    queryFn: ({ signal }) => fetchProjectOriginals(projectId as string, signal),
    staleTime: 30_000,
    enabled: projectReadEnabled(Boolean(projectId) && enabled),
  });
  return useMemo(() => {
    const items = query.data?.items;
    if (!items?.length) return EMPTY;
    return new Map(items.map((item) => [item.documentId, item]));
  }, [query.data?.items]);
}
