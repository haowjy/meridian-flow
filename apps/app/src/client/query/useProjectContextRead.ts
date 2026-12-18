import type { ContextReadResponse } from "@meridian/contracts/protocol";
import { useQuery } from "@tanstack/react-query";

import { getProjectDocumentRead } from "@/client/api/projects-api";
import { projectReadEnabled } from "./project-read-gate";

export type ContextReadStatus = {
  data: ContextReadResponse | null;
  status: "loading" | "ready" | "error";
  isError: boolean;
  isFetching: boolean;
  refetch: () => Promise<ContextReadResponse | null>;
};

export type ProjectContextReadOptions = {
  /** Reads again when it changes, such as a stored file's object after its bytes are replaced. */
  revision?: string;
  /** The Work draft whose bytes to read; Live's when absent. */
  draftId?: string | null;
  staleTime?: number;
  gcTime?: number;
  refetchOnWindowFocus?: boolean;
};

export function useProjectContextRead(
  projectId: string,
  documentId: string | null,
  options?: ProjectContextReadOptions,
): ContextReadStatus {
  const result = useQuery({
    queryKey: [
      "projects",
      projectId,
      "context",
      "read",
      documentId,
      options?.draftId ?? null,
      options?.revision,
    ] as const,
    queryFn: ({ signal }) =>
      getProjectDocumentRead(projectId, documentId ?? "", { signal }, options?.draftId ?? null),
    enabled: projectReadEnabled(Boolean(projectId && documentId)),
    // Signed URLs are short-lived. Re-fetch on focus / remount unless caller opts into caching.
    staleTime: options?.staleTime ?? 0,
    gcTime: options?.gcTime ?? 60_000,
    refetchOnWindowFocus: options?.refetchOnWindowFocus,
    retry: 0,
  });

  return {
    data: result.data ?? null,
    status: result.isError ? "error" : result.data ? "ready" : "loading",
    isError: result.isError,
    isFetching: result.isFetching,
    refetch: async () => (await result.refetch()).data ?? null,
  };
}
