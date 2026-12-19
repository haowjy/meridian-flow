import { isAgentPackagePath } from "@meridian/contracts/agents";
import type {
  ProjectContextTreeScheme,
  TrashEntryFacts,
  TreeListRef,
} from "@meridian/contracts/protocol";
import { pathOf } from "@meridian/project-tree";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import { foldersAbove, listIsReadable } from "@/core/tree-list/standing";
import { getTrash, getTrashedDocument } from "../api/projects-api";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";
import { useTreeList } from "./useProjectTree";
import { useSpaceMounts } from "./useSpaceMounts";

export type TrashEntry = {
  nodeId: string;
  deleteId: string;
  kind: "document" | "folder" | "mount";
  name: string;
  filetype?: string;
  scheme: ProjectContextTreeScheme;
  list: TreeListRef;
  isPersonal: boolean;
  folders: readonly string[];
  documents: number;
  kept: TrashEntryFacts | null;
};

export function useTrashRows(projectId: string): readonly TrashEntry[] | null {
  const accountId = useAccountId();
  const { personal: personalState, isLoading: mountsLoading } = useSpaceMounts(projectId, {
    enabled: Boolean(projectId),
  });
  const personalMount = personalState?.state === "attached" ? personalState.mount : null;
  const project = useTreeList(projectId ? { kind: "project", projectId } : null);
  const personal = useTreeList(
    personalMount ? { kind: "project", projectId: personalMount.targetSpaceId } : null,
  );
  const account = useTreeList({ kind: "account", userId: accountId });
  const personalSpaceId = personalMount?.targetSpaceId ?? null;
  const versions = [project, personal, account].map((list) => list.snapshot?.version);
  return useMemo(() => {
    if (mountsLoading) return null;
    const sources = personalSpaceId ? [project, personal, account] : [project, account];
    if (!sources.every(({ session, snapshot }) => session && snapshot)) return null;
    if (!sources.every(({ snapshot }) => snapshot && listIsReadable(snapshot.status))) return null;
    const seen = new Set<string>();
    return sources.flatMap(({ session }) => {
      const projection = session?.replay();
      if (!session || !projection) return [];
      const list = session.list;
      const isPersonal =
        personalSpaceId !== null && list.kind === "project" && list.projectId === personalSpaceId;
      return [...projection.trash].reverse().flatMap((entry): TrashEntry[] => {
        const node = projection.nodes.get(entry.node);
        const scheme = list.kind === "account" ? "home" : "space";
        if (!node || node.purged || seen.has(node.id)) return [];
        if (isAgentPackagePath(scheme, pathOf(projection, node))) return [];
        seen.add(node.id);
        return [
          {
            nodeId: node.id,
            deleteId: entry.id,
            kind: node.kind === "file" ? "document" : node.kind,
            name: node.name,
            ...(node.filetype ? { filetype: node.filetype } : {}),
            scheme,
            list,
            isPersonal,
            folders: foldersAbove(projection, node),
            documents:
              node.kind === "folder"
                ? entry.cascade.filter((id) => {
                    const below = projection.nodes.get(id);
                    return (
                      below && (below.kind === "document" || below.kind === "file") && !below.purged
                    );
                  }).length
                : 0,
            kept: null,
          },
        ];
      });
    });
  }, [mountsLoading, personalSpaceId, project, personal, account, ...versions]);
}

export function useDocumentTrash(projectId: string) {
  const rows = useTrashRows(projectId);
  const query = useQuery({
    queryKey: projectQueryKeys.trash(projectId),
    queryFn: ({ signal }) => getTrash(projectId, { signal }),
  });
  const kept = useMemo(
    () => new Map((query.data?.entries ?? []).map((entry) => [entry.nodeId, entry])),
    [query.data],
  );
  const { refetch } = query;
  useEffect(() => {
    if (rows?.some((row) => !kept.has(row.nodeId))) void refetch({ cancelRefetch: false });
  }, [rows, refetch]);
  const data = useMemo(() => {
    if (!rows) return undefined;
    const withKept = rows.map((row) => ({ ...row, kept: kept.get(row.nodeId) ?? null }));
    const unanswered = withKept.filter((row) => !row.kept);
    const answered = withKept
      .filter((row) => row.kept)
      .sort((a, b) => (b.kept?.removal.time ?? "").localeCompare(a.kept?.removal.time ?? ""));
    return { entries: [...unanswered, ...answered] };
  }, [rows, kept]);
  return { data, isError: query.isError, isPending: !data, refetch: query.refetch };
}

export function useTrashedDocument(projectId: string, documentId: string | null) {
  return useQuery({
    queryKey: projectQueryKeys.trashedDocument(projectId, documentId ?? ""),
    queryFn: ({ signal }) => getTrashedDocument(projectId, documentId as string, { signal }),
    enabled: projectReadEnabled(documentId !== null),
  });
}
