import { t } from "@lingui/core/macro";
import { PERSONAL_SPACE_ALIAS, parseToolAddress, UNFILED_ROOT } from "@meridian/contracts/address";
import {
  type SpaceMountSummary,
  sourceAddress,
  type TreeListRef,
} from "@meridian/contracts/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useReducer, useRef } from "react";
import { useAccountId, useOptionalTreeLists } from "@/client/account/account-context";
import { treeFileFromChatUpload } from "@/client/project-shell/open-document-from-file";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { type ChatUpload, useChatUploads } from "@/client/query/useChatUploads";
import { useIsProjectPendingCreation } from "@/client/query/useProjectCreation";
import { scratchListOf, treeRootId, useTreeList } from "@/client/query/useProjectTree";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import { useSpaceProperties } from "@/client/query/useSpaceProperties";
import { useWorks } from "@/client/query/useWorks";
import { readAccountRecents } from "@/client/recents";
import {
  type ReferenceSourceView,
  type ReferenceWork,
  referenceRowForFile,
  referenceRowForFolder,
  referenceSourceOf,
} from "@/core/completion";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import {
  buildTreeView,
  type TreeFile,
  type TreeView,
  withoutSystemPaths,
} from "@/core/project-tree/tree-view";
import { listIsReadable } from "@/core/tree-list/standing";
import type { TreeListHandle } from "@/core/tree-list/tree-list-registry";
import { areaOf, schemeLabel } from "@/features/project/context/context-schemes";

type MountedReferenceEntry = {
  id: string;
  mount: SpaceMountSummary;
  view: ReferenceSourceView & { tree: TreeView };
  isComplete: boolean;
  isError: boolean;
};

function useMountedReferenceSources(
  projectId: string | null | undefined,
  enabled: boolean,
): readonly MountedReferenceEntry[] {
  const registry = useOptionalTreeLists();
  const { mounts, personalMount } = useSpaceMounts(projectId ?? "", {
    enabled: enabled && Boolean(projectId),
  });
  const allMounts = useMemo(
    () => [...(personalMount ? [personalMount] : []), ...mounts],
    [personalMount, mounts],
  );
  const mountsKey = allMounts.map((m) => `${m.alias}:${m.targetSpaceId}`).join("|");
  const handlesRef = useRef<Map<string, TreeListHandle>>(new Map());
  const [revision, bump] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!registry || !enabled || allMounts.length === 0) {
      handlesRef.current = new Map();
      bump();
      return;
    }
    const acquired = new Map<string, TreeListHandle>();
    const unsubscribes: Array<() => void> = [];
    for (const mount of allMounts) {
      if (acquired.has(mount.targetSpaceId)) continue;
      const handle = registry.acquire({ kind: "project", projectId: mount.targetSpaceId });
      acquired.set(mount.targetSpaceId, handle);
      unsubscribes.push(handle.session.subscribe(bump));
    }
    handlesRef.current = acquired;
    bump();
    return () => {
      for (const unsub of unsubscribes) unsub();
      for (const handle of acquired.values()) handle.release();
      if (handlesRef.current === acquired) handlesRef.current = new Map();
    };
    // `mountsKey` captures the exact set of mount aliases and targetSpaceIds.
  }, [registry, enabled, mountsKey]);

  return useMemo(() => {
    void revision;
    const entries: MountedReferenceEntry[] = [];
    for (const mount of allMounts) {
      const handle = handlesRef.current.get(mount.targetSpaceId);
      const snapshot = handle?.session.getSnapshot() ?? null;
      if (!handle || !snapshot) continue;
      const id = treeRootId(handle.session.list);
      const full = buildTreeView({
        list: handle.session.list,
        projection: handle.session.replay(),
        scheme: "space",
        id,
        mount: { kind: "mount", alias: mount.alias },
      });
      const tree = withoutSystemPaths(full);
      const ownerLabel = mount.alias === PERSONAL_SPACE_ALIAS ? t`Your files` : mount.targetName;
      entries.push({
        id,
        mount,
        view: {
          source: {
            id,
            scheme: "space",
            authority: { kind: "mount", projectId: mount.targetSpaceId, alias: mount.alias },
            ownerLabel,
          },
          tree,
        },
        isComplete: listIsReadable(snapshot.status),
        isError: snapshot.status === "denied",
      });
    }
    return entries;
  }, [allMounts, revision]);
}

export function useReferenceBrowserCatalog({
  projectId,
  workId,
  label,
  rootThreadId,
  chatThreadId,
  documentId,
}: {
  projectId: string | null | undefined;
  workId: string | null | undefined;
  label: string;
  rootThreadId?: string | null;
  chatThreadId?: string | null;
  /** The document being edited, left out of the recent documents `@` leads with. */
  documentId?: string | null;
}): ReferenceBrowserCatalog | null {
  const accountId = useAccountId();
  const queryClient = useQueryClient();
  const projectPending = useIsProjectPendingCreation(projectId);
  const scratchList = useMemo(
    () => scratchListOf({ workId, rootThreadId }),
    [workId, rootThreadId],
  );
  useTreeList(projectId ? scratchList : null);
  const trees = useProjectTrees(projectId ?? "");
  const mounted = useMountedReferenceSources(projectId, Boolean(projectId) && !projectPending);
  const uploads = useChatUploads(projectId ?? "", chatThreadId);
  const flat = useMemo(() => uploadView(uploads.uploads), [uploads.uploads]);
  const { works, nameOf } = useWorks(projectId ?? "", { enabled: Boolean(projectId) });
  const workNames = useMemo(
    () => new Map<string, string>(works?.map((work) => [work.id, nameOf(work)])),
    [works, nameOf],
  );
  const properties = useSpaceProperties(projectId);
  const aliases = useMemo(() => new Map(properties.aliases), [properties.aliases]);

  const warmSources = useMemo(
    () => [
      ...trees.sources
        .filter(({ scheme }) => scheme !== "scratch" && scheme !== "home")
        .map(({ id }) => id),
      ...mounted.map(({ id }) => id),
      ...(scratchList ? [treeRootId(scratchList)] : []),
      ...(flat ? [flat.source.id] : []),
    ],
    [trees.sources, mounted, scratchList, flat],
  );
  const workRows = useMemo<readonly ReferenceWork[]>(
    () =>
      (works ?? []).flatMap((work) => {
        const source = trees.sources.find(
          ({ list }) => list.kind === "work-scratch" && list.workId === work.id,
        );
        return source && work.handle
          ? [{ sourceId: source.id, name: nameOf(work), handle: work.handle }]
          : [];
      }),
    [works, nameOf, trees.sources],
  );

  const latest = useRef({
    trees,
    mounted,
    workNames,
    warmSources,
    workRows,
    flat,
    works,
    aliases,
    documentId,
  });
  const listeners = useRef(new Set<() => void>());
  useEffect(() => {
    latest.current = {
      trees,
      mounted,
      workNames,
      warmSources,
      workRows,
      flat,
      works,
      aliases,
      documentId,
    };
    for (const listener of [...listeners.current]) listener();
  }, [trees, mounted, workNames, warmSources, workRows, flat, works, aliases, documentId]);

  return useMemo(() => {
    if (!projectId || projectPending) return null;
    const read = (sourceId: string): ReferenceSourceView | null => {
      const {
        trees: current,
        mounted: currentMounts,
        workNames: names,
        flat: uploads,
      } = latest.current;
      if (uploads?.source.id === sourceId) return uploads;
      const mountedEntry = currentMounts.find((candidate) => candidate.id === sourceId);
      if (mountedEntry) return mountedEntry.view;
      const source = current.sources.find((candidate) => candidate.id === sourceId);
      const tree = source ? current.tree(source.id) : null;
      if (!source || !tree) return null;
      const owner = source.list;
      const work =
        owner.kind === "work-scratch"
          ? latest.current.works?.find(({ id }) => id === owner.workId)
          : null;
      const at = parseToolAddress(tree.root.uri)?.mount;
      const authority = work?.handle
        ? { workId: work.id, workHandle: work.handle }
        : at?.kind === "scratch" && at.owner?.kind === "chat"
          ? { kind: "lineage" as const, rootThreadRef: at.owner.chatRef }
          : { kind: "contextual" as const };
      return {
        source: referenceSourceOf(
          { ...source, authority },
          {
            projectId,
            accountId,
            ownerLabel: owner.kind === "work-scratch" ? names.get(owner.workId) : undefined,
          },
        ),
        tree,
      };
    };
    return {
      label,
      resolveReference: (reference) => {
        const { trees: current, mounted: currentMounts } = latest.current;
        if (reference.kind === "file") {
          const uploads = latest.current.flat;
          const upload = uploads?.tree.entry(reference.id);
          if (uploads && upload?.kind === "file")
            return referenceRowForFile(upload, uploads.source);
          const place = current.find(reference.id);
          const view = place ? read(place.source.id) : null;
          if (place && view) return referenceRowForFile(place.file, view.source);
          for (const entry of currentMounts) {
            const file = entry.view.tree.findDocument(reference.id);
            if (file) return referenceRowForFile(file, entry.view.source);
          }
          return null;
        }
        for (const source of current.sources) {
          const entry = current.tree(source.id)?.entry(reference.id);
          const view = read(source.id);
          if (entry?.kind === "dir" && view) return referenceRowForFolder(entry, view.source);
        }
        for (const mountedEntry of currentMounts) {
          const entry = mountedEntry.view.tree.entry(reference.id);
          if (entry?.kind === "dir") return referenceRowForFolder(entry, mountedEntry.view.source);
        }
        return null;
      },
      isReferenceMissing: ({ id, authority }) => {
        const { trees: current, mounted: currentMounts, flat: uploads } = latest.current;
        if (authority.kind === "chat") {
          if (!uploads || uploads.source.id !== authority.chatId) return false;
          return !uploads.tree.entry(id);
        }
        if (authority.kind === "mount") {
          const entry = currentMounts.find(
            (candidate) =>
              candidate.mount.targetSpaceId === authority.projectId &&
              candidate.mount.alias === authority.alias,
          );
          if (!entry?.isComplete) return false;
          return !entry.view.tree.findDocument(id);
        }
        const list: TreeListRef | null =
          authority.kind === "project"
            ? { kind: "project", projectId: authority.projectId }
            : authority.kind === "user"
              ? { kind: "account", userId: authority.userId }
              : authority.kind === "work"
                ? { kind: "work-scratch", workId: authority.workId }
                : authority.kind === "lineage"
                  ? { kind: "lineage-scratch", rootThreadId: authority.rootThreadId }
                  : null;
        if (!list) return false;
        const sourceId = treeRootId(list);
        if (!current.isSourceComplete(sourceId)) return false;
        return !current.tree(sourceId)?.findDocument(id);
      },
      openContext: () => ({
        warmSources: latest.current.warmSources,
        works: latest.current.workRows,
        unfiledLabel: areaOf("space", UNFILED_ROOT).area,
        areaMarker: t`area`,
      }),
      port: {
        subscribe: (listener) => {
          listeners.current.add(listener);
          return () => listeners.current.delete(listener);
        },
        status: (sourceId) => {
          const mountedEntry = latest.current.mounted.find(
            (candidate) => candidate.id === sourceId,
          );
          if (mountedEntry) {
            return mountedEntry.isError ? "error" : mountedEntry.isComplete ? "ready" : "loading";
          }
          return latest.current.trees.isError
            ? "error"
            : latest.current.trees.isComplete
              ? "ready"
              : "loading";
        },
        read,
        aliases: () => latest.current.aliases,
        // Read when the menu ranks, so a recents change doesn't re-render every picker host.
        recent: () =>
          readAccountRecents(projectId)
            .filter((item) => item.documentId !== latest.current.documentId)
            .map((item) => item.documentId),
        // Only a copy older than the query's staleTime refetches, so typing doesn't flood the server.
        refreshAliases: () =>
          void queryClient.refetchQueries({
            queryKey: projectQueryKeys.properties(projectId),
            stale: true,
          }),
      },
    };
  }, [accountId, label, projectId, projectPending, queryClient]);
}

function uploadView(uploads: readonly ChatUpload[]): ReferenceSourceView | null {
  const authority = uploads[0]?.reference?.authority;
  if (authority?.kind !== "chat") return null;
  const { chatId, chatRef } = authority;
  const root = {
    kind: "dir" as const,
    entryId: chatId,
    parentId: null,
    path: "",
    name: schemeLabel("uploads"),
    uri: sourceAddress("uploads", "", chatRef ? { kind: "chat", chatRef } : { kind: "contextual" })
      .normalized,
  };
  const files = uploads.flatMap((row): TreeFile[] => {
    const file = treeFileFromChatUpload(row, chatId);
    return file ? [file] : [];
  });
  const byId = new Map(files.map((row) => [row.entryId, row]));
  return {
    source: { id: chatId, scheme: "uploads", authority, ownerLabel: "" },
    tree: {
      root,
      children: (parent) => (parent === chatId ? files : []),
      descendants: (parent) => (parent === chatId ? [...byId.keys()] : []),
      entry: (id) => (id === chatId ? root : (byId.get(id) ?? null)),
    },
  };
}
