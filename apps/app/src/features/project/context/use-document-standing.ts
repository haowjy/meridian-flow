import { useCallback, useSyncExternalStore } from "react";
import { useProjectStandings } from "@/client/account/account-context";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import type { DocumentStanding } from "@/core/tree-list/standing";

const WAITING: DocumentStanding = { kind: "waiting" };
const unwatched = () => undefined;

export function useStandingProjectOf(projectId: string, enabled = true) {
  const { resolveMount } = useSpaceMounts(projectId, { enabled });
  return useCallback(
    (mountAlias?: string | null) =>
      mountAlias ? (resolveMount(mountAlias)?.targetSpaceId ?? null) : projectId,
    [projectId, resolveMount],
  );
}

export function useDocumentStanding(
  projectId: string,
  documentId: string | null,
  mountAlias?: string | null,
): DocumentStanding {
  const standings = useProjectStandings();
  const standingProjectId = useStandingProjectOf(projectId, !!mountAlias)(mountAlias);
  const subscribe = useCallback(
    (listener: () => void) =>
      documentId && standingProjectId ? standings.watch(standingProjectId, listener) : unwatched,
    [standings, standingProjectId, documentId],
  );
  const read = useCallback(
    () =>
      documentId && standingProjectId ? standings.standing(standingProjectId, documentId) : WAITING,
    [standings, standingProjectId, documentId],
  );
  return useSyncExternalStore(subscribe, read, () => WAITING);
}
