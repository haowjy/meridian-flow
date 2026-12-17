import {
  type AgentFiles,
  type AgentPackageStatus,
  type AgentsLevel,
  agentsLocationOf,
} from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  useAccountEpochSignal,
  useAccountId,
  useOptionalTreeLists,
} from "@/client/account/account-context";
import {
  listAgentFiles,
  listAgentPackageUpdates,
  readSavedAgentFile,
  readThreadAgent,
  readUpstreamAgentFile,
} from "@/client/api/agents-api";
import type { DocumentSession } from "@/core/editor/document-session";
import { HINT_BACKED_QUERY } from "./AppQueryProvider";
import {
  projectAgentFiles,
  useAgentCommandRecords,
  usePendingPackageDeletes,
} from "./agent-commands";
import { agentFilesKey } from "./agent-files-cache";
import { projectReadEnabled } from "./project-read-gate";
import { threadQueryKeys } from "./thread-query-keys";
import { useProjectTreeViews } from "./useProjectTree";

const AGENTS_SCHEMES = ["space", "home"] as const;

type OpenAgentFile = { level: AgentsLevel; folder: string; path: string; session: DocumentSession };

export function useAgentFiles(projectId: string, openFile?: OpenAgentFile): AgentFiles | null {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const registry = useOptionalTreeLists();
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const project = trees.space.tree;
  const user = trees.home.tree;
  const treesRef = useRef({ project, user });
  treesRef.current = { project, user };
  const files = useMemo(
    () =>
      [project, user]
        .flatMap((tree) =>
          (tree?.files() ?? []).flatMap((file) => {
            const scheme = tree === project ? "space" : "home";
            const at = agentsLocationOf(sourceAddress(scheme, file.path));
            return at ? [`${at.level}:${at.path}:${file.documentId}`] : [];
          }),
        )
        .sort()
        .join("|"),
    [project, user],
  );
  const seenFilesRef = useRef<{ scope: string; files: string } | null>(null);
  const treesReady = project !== null && user !== null;
  useEffect(() => {
    if (!projectId || !treesReady) return;
    const scope = `${projectId}|${accountId}`;
    const prev = seenFilesRef.current;
    seenFilesRef.current = { scope, files };
    if (!prev || prev.scope !== scope || prev.files === files) return;
    void queryClient.invalidateQueries({ queryKey: [...agentFilesKey(projectId), accountId] });
  }, [accountId, files, projectId, queryClient, treesReady]);

  const query = useQuery({
    queryKey: [...agentFilesKey(projectId), accountId],
    queryFn: async ({ signal }) => {
      const readSignal = AbortSignal.any([accountSignal, signal]);
      const { project: liveProject, user: liveUser } = treesRef.current;
      // Wait for local tree edits to reach the server before reading Agent files.
      await Promise.all(
        [liveProject?.list, liveUser?.list].map(
          (list) => list && registry?.opened(list)?.whenSaved(readSignal),
        ),
      );
      readSignal.throwIfAborted();
      const startedAt = Date.now();
      return { files: await listAgentFiles(readSignal, projectId), startedAt };
    },
    enabled: projectReadEnabled(Boolean(projectId)),
    placeholderData: keepPreviousData,
    ...HINT_BACKED_QUERY,
  });
  const commands = useAgentCommandRecords(projectId);
  const pendingDeletes = usePendingPackageDeletes(projectId);
  const pkg =
    openFile &&
    query.data?.files.packages.find(
      ({ level, folder }) => level === openFile.level && folder === openFile.folder,
    );
  const alreadyChanged = pkg?.changes.some(({ path }) => path === openFile?.path);
  const pending = usePendingFileEdit(
    projectId,
    openFile && !alreadyChanged ? openFile.session : null,
  );
  return useMemo(
    () =>
      projectAgentFiles(
        query.data?.files ?? null,
        commands,
        query.data?.startedAt ?? 0,
        pending && openFile ? { ...openFile, since: pending } : undefined,
        pendingDeletes,
      ),
    [query.data, commands, openFile, pending, pendingDeletes],
  );
}

export function useAgentPackageUpdates(projectId: string, files: AgentFiles | null) {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const installed = (files?.packages ?? []).flatMap(({ level, folder, state, import: source }) =>
    state !== "removed" && source?.chosen && source.url
      ? [`${level}|${folder}|${source.url}|${source.commit}`]
      : [],
  );
  const { data } = useQuery({
    queryKey: ["agent-package-updates", accountId, projectId, installed.sort()],
    queryFn: ({ signal }) =>
      listAgentPackageUpdates(AbortSignal.any([signal, accountSignal]), projectId),
    enabled: projectReadEnabled(Boolean(projectId) && installed.length > 0),
    staleTime: 3 * 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  return (pkg: AgentPackageStatus | undefined) =>
    pkg?.import?.chosen && pkg.state !== "removed"
      ? data?.find(
          ({ level, folder, fromCommit }) =>
            level === pkg.level && folder === pkg.folder && fromCommit === pkg.import?.commit,
        )?.version
      : undefined;
}

function usePendingFileEdit(projectId: string, session: DocumentSession | null): number | null {
  const accountId = useAccountId();
  const client = useQueryClient();
  const [pending, setPending] = useState<{ session: DocumentSession; since: number } | null>(null);
  useEffect(() => {
    if (!session) return;
    let dirty = false;
    let epoch = 0;
    const unsubscribe = session.subscribe(({ status, serverHasLocalChanges }) => {
      const next =
        status !== "syncing" &&
        status !== "detached" &&
        !serverHasLocalChanges &&
        session.hasUnsavedEdits();
      if (next === dirty) return;
      dirty = next;
      const cut = ++epoch;
      if (dirty) {
        setPending({ session, since: Date.now() });
      } else {
        // Package reads can see acknowledged typing before the room's durability hint.
        void client
          .invalidateQueries({ queryKey: [...agentFilesKey(projectId), accountId] })
          .then(() => {
            if (cut === epoch) setPending(null);
          });
      }
    });
    return () => {
      ++epoch;
      unsubscribe();
      setPending((current) => (current?.session === session ? null : current));
    };
  }, [accountId, client, projectId, session]);
  return pending?.session === session ? pending.since : null;
}

export function useSavedAgentFile(
  file: { projectId?: string; level: AgentsLevel; path: string; saveId: string | null } | null,
) {
  const accountSignal = useAccountEpochSignal();
  const accountId = useAccountId();
  return useQuery({
    queryKey: ["agent-saved-file", accountId, file],
    queryFn: ({ signal }) =>
      readSavedAgentFile(
        AbortSignal.any([accountSignal, signal]),
        file ?? { level: "user", path: "" },
      ),
    enabled: file !== null,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useUpstreamAgentFile(
  file: { projectId?: string; level: AgentsLevel; path: string; commit?: string | null } | null,
) {
  const accountSignal = useAccountEpochSignal();
  const accountId = useAccountId();
  return useQuery({
    queryKey: ["agent-upstream-file", accountId, file],
    queryFn: ({ signal }) =>
      readUpstreamAgentFile(
        AbortSignal.any([accountSignal, signal]),
        file
          ? {
              level: file.level,
              path: file.path,
              projectId: file.level === "project" ? file.projectId : undefined,
            }
          : { level: "user", path: "" },
      ),
    enabled: file !== null,
    ...HINT_BACKED_QUERY,
  });
}

export function useThreadAgent(threadId: string | null) {
  const accountSignal = useAccountEpochSignal();
  const accountId = useAccountId();
  return useQuery({
    queryKey: [...threadQueryKeys.agent(threadId), accountId],
    queryFn: ({ signal }) =>
      readThreadAgent(AbortSignal.any([accountSignal, signal]), threadId ?? ""),
    enabled: threadId !== null,
    staleTime: 0,
  });
}
