import { t } from "@lingui/core/macro";
import { matchOmittedExtension } from "@meridian/contracts";
import {
  PERSONAL_SPACE_ALIAS,
  parseToolAddress,
  sameMount,
  UNFILED_ROOT,
} from "@meridian/contracts/address";
import { sourceAddress, type TreeListRef } from "@meridian/contracts/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useAccountId } from "@/client/account/account-context";
import { treeFileFromChatUpload } from "@/client/project-shell/open-document-from-file";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { type ChatUpload, useChatUploads } from "@/client/query/useChatUploads";
import { useIsProjectPendingCreation } from "@/client/query/useProjectCreation";
import { scratchListOf, treeRootId, useTreeList } from "@/client/query/useProjectTree";
import { useProjectTrees } from "@/client/query/useProjectTrees";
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
import type { TreeFile } from "@/core/project-tree/tree-view";
import { areaOf, schemeLabel } from "@/features/project/context/context-schemes";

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
  const trees = useProjectTrees(projectId ?? "", {
    includeMounts: Boolean(projectId) && !projectPending,
  });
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
      ...(scratchList ? [treeRootId(scratchList)] : []),
      ...(flat ? [flat.source.id] : []),
    ],
    [trees.sources, scratchList, flat],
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

  const uploadsStatus: "loading" | "ready" | "error" = !chatThreadId
    ? "ready"
    : uploads.isError
      ? "error"
      : uploads.isLoading
        ? "loading"
        : "ready";

  const latest = useRef({
    trees,
    workNames,
    warmSources,
    workRows,
    flat,
    uploadsStatus,
    works,
    aliases,
    documentId,
  });
  const listeners = useRef(new Set<() => void>());
  useEffect(() => {
    latest.current = {
      trees,
      workNames,
      warmSources,
      workRows,
      flat,
      uploadsStatus,
      works,
      aliases,
      documentId,
    };
    for (const listener of [...listeners.current]) listener();
  }, [trees, workNames, warmSources, workRows, flat, uploadsStatus, works, aliases, documentId]);

  return useMemo(() => {
    if (!projectId || projectPending) return null;
    const read = (sourceId: string): ReferenceSourceView | null => {
      const { trees: current, workNames: names, flat: uploads } = latest.current;
      if (uploads?.source.id === sourceId) return uploads;
      const source = current.sources.find((candidate) => candidate.id === sourceId);
      const tree = source ? current.tree(source.id) : null;
      if (!source || !tree) return null;
      const owner = source.list;
      const work =
        owner.kind === "work-scratch"
          ? latest.current.works?.find(({ id }) => id === owner.workId)
          : null;
      const at = parseToolAddress(tree.root.uri)?.mount;
      const authority = source.mount
        ? ({
            kind: "mount",
            projectId: source.mount.targetSpaceId,
            alias: source.mount.alias,
          } as const)
        : work?.handle
          ? { workId: work.id, workHandle: work.handle }
          : at?.kind === "scratch" && at.owner?.kind === "chat"
            ? { kind: "lineage" as const, rootThreadRef: at.owner.chatRef }
            : { kind: "contextual" as const };
      const ownerLabel = source.mount
        ? source.mount.alias === PERSONAL_SPACE_ALIAS
          ? t`Your files`
          : source.mount.targetName
        : owner.kind === "work-scratch"
          ? names.get(owner.workId)
          : undefined;
      return {
        source: referenceSourceOf({ ...source, authority }, { projectId, accountId, ownerLabel }),
        tree,
      };
    };
    return {
      projectId,
      label,
      resolveReference: (reference) => {
        const { trees: current } = latest.current;
        if (reference.kind === "file") {
          const uploads = latest.current.flat;
          const upload = uploads?.tree.entry(reference.id);
          if (uploads && upload?.kind === "file")
            return referenceRowForFile(upload, uploads.source);
          const place = current.find(reference.id);
          const view = place ? read(place.source.id) : null;
          return place && view ? referenceRowForFile(place.file, view.source) : null;
        }
        for (const source of current.sources) {
          const entry = current.tree(source.id)?.entry(reference.id);
          const view = read(source.id);
          if (entry?.kind === "dir" && view) return referenceRowForFolder(entry, view.source);
        }
        return null;
      },
      resolveUri: (uri) => {
        const requested = parseToolAddress(uri);
        if (!requested) return null;
        const { mount, path } = requested;
        const contextual =
          (mount.kind === "scratch" && !mount.owner) ||
          (mount.kind === "uploads" && !mount.chatRef);
        const uploads = latest.current.flat;
        if (uploads && mount.kind === "uploads") {
          const uploadRoot = parseToolAddress(uploads.tree.root.uri);
          if (uploadRoot && (contextual || sameMount(uploadRoot.mount, mount))) {
            const match = uploads.tree
              .children(uploads.tree.root.entryId)
              .find((entry) => entry.kind === "file" && entry.uri === requested.normalized);
            if (match?.kind === "file") return referenceRowForFile(match, uploads.source);
          }
        }
        const { trees: current } = latest.current;
        for (const source of current.sources) {
          const tree = current.tree(source.id);
          if (!tree) continue;
          const root = parseToolAddress(tree.root.uri);
          if (!root || (!contextual && !sameMount(root.mount, mount))) continue;
          if (contextual && root.mount.kind !== mount.kind) continue;
          const view = read(source.id);
          if (!view) continue;
          const found = tree.findPath(path);
          if (found?.kind === "file") return referenceRowForFile(found, view.source);
          if (found?.kind === "dir") return referenceRowForFolder(found, view.source);
          const slash = path.lastIndexOf("/");
          const folder = tree.findFolder(path.slice(0, Math.max(slash, 0)));
          const files = folder
            ? tree.children(folder.entryId).filter((entry) => entry.kind === "file")
            : [];
          const omitted = matchOmittedExtension(files, path.slice(slash + 1), (entry) =>
            entry.path.slice(entry.path.lastIndexOf("/") + 1),
          );
          if (omitted) return referenceRowForFile(omitted, view.source);
        }
        return null;
      },
      uploadsStatus: () => latest.current.uploadsStatus,
      isReferenceMissing: ({ id, authority }) => {
        const { trees: current, flat: uploads } = latest.current;
        if (authority.kind === "chat") {
          if (!uploads || uploads.source.id !== authority.chatId) return false;
          return !uploads.tree.entry(id);
        }
        const list: TreeListRef | null =
          authority.kind === "project" || authority.kind === "mount"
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
        status: (sourceId) =>
          latest.current.flat?.source.id === sourceId
            ? latest.current.uploadsStatus
            : latest.current.trees.sourceStatus(sourceId),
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
