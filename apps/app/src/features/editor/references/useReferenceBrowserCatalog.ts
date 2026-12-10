import { t } from "@lingui/core/macro";
import { parseToolAddress, UNFILED_ROOT } from "@meridian/contracts/address";
import {
  classifyFiletype,
  readSegment,
  sourceAddress,
  splitExtension,
} from "@meridian/contracts/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useAccountId, useOptionalTreeLists } from "@/client/account/account-context";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { type ChatUpload, useChatUploads } from "@/client/query/useChatUploads";
import { useIsProjectPendingCreation } from "@/client/query/useProjectCreation";
import { scratchListOf, treeRootId, useTreeList } from "@/client/query/useProjectTree";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { useMountedTreeView, useSpaceMounts } from "@/client/query/useSpaceMounts";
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
import { listIsReadable } from "@/core/tree-list/standing";
import type { TreeListHandle } from "@/core/tree-list/tree-list-registry";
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
  const registry = useOptionalTreeLists();
  const queryClient = useQueryClient();
  const projectPending = useIsProjectPendingCreation(projectId);
  const scratchList = useMemo(
    () => scratchListOf({ workId, rootThreadId }),
    [workId, rootThreadId],
  );
  useTreeList(projectId ? scratchList : null);
  const trees = useProjectTrees(projectId ?? "");
  const { personalMount } = useSpaceMounts(projectId ?? "", { enabled: Boolean(projectId) });
  const personalTree = useMountedTreeView(personalMount, {
    enabled: Boolean(projectId) && personalMount !== null,
  });
  const personalLabel = t`Your files`;
  const personalSourceId = personalMount
    ? treeRootId({ kind: "project", projectId: personalMount.targetSpaceId })
    : null;
  const personalView = useMemo<ReferenceSourceView | null>(() => {
    if (!personalMount || !personalTree.tree || !personalSourceId) return null;
    const tree = personalTree.tree;
    const root = { ...tree.root, name: personalLabel };
    return {
      source: {
        id: personalSourceId,
        scheme: "home",
        authority: { kind: "project", projectId: personalMount.targetSpaceId },
        ownerLabel: personalLabel,
      },
      tree: {
        root,
        children: tree.children,
        descendants: tree.descendants,
        entry: (id) => (id === root.entryId ? root : tree.entry(id)),
      },
    };
  }, [personalMount, personalTree.tree, personalSourceId, personalLabel]);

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
      ...(personalSourceId ? [personalSourceId] : []),
      ...(scratchList ? [treeRootId(scratchList)] : []),
      ...(flat ? [flat.source.id] : []),
    ],
    [trees.sources, personalSourceId, scratchList, flat],
  );
  const workRows = useMemo<readonly ReferenceWork[]>(
    () =>
      (works ?? []).flatMap((work) =>
        work.handle
          ? [
              {
                sourceId: treeRootId({ kind: "work-scratch", workId: work.id }),
                name: nameOf(work),
                handle: work.handle,
              },
            ]
          : [],
      ),
    [works, nameOf],
  );

  const retainedHandles = useRef(new Set<TreeListHandle>());
  useEffect(
    () => () => {
      for (const handle of [...retainedHandles.current]) handle.release();
      retainedHandles.current.clear();
    },
    [],
  );

  const latest = useRef({
    trees,
    personalSourceId,
    personalTree,
    personalView,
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
      personalSourceId,
      personalTree,
      personalView,
      workNames,
      warmSources,
      workRows,
      flat,
      works,
      aliases,
      documentId,
    };
    for (const listener of [...listeners.current]) listener();
  }, [
    trees,
    personalSourceId,
    personalTree,
    personalView,
    workNames,
    warmSources,
    workRows,
    flat,
    works,
    aliases,
    documentId,
  ]);

  return useMemo(() => {
    if (!projectId || projectPending) return null;
    const read = (sourceId: string): ReferenceSourceView | null => {
      const {
        trees: current,
        personalView: personal,
        workNames: names,
        flat: uploads,
      } = latest.current;
      if (uploads?.source.id === sourceId) return uploads;
      if (personal?.source.id === sourceId) return personal;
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
    const retain = (sourceId: string): (() => void) => {
      if (!registry) return () => {};
      const work = latest.current.works?.find(
        (candidate) => treeRootId({ kind: "work-scratch", workId: candidate.id }) === sourceId,
      );
      if (!work) return () => {};
      const handle = registry.acquire({ kind: "work-scratch", workId: work.id });
      retainedHandles.current.add(handle);
      return () => {
        retainedHandles.current.delete(handle);
        handle.release();
      };
    };
    const status = (sourceId: string): "loading" | "ready" | "error" => {
      const {
        trees: current,
        personalSourceId: personalId,
        personalTree: personal,
        flat: uploads,
        works: allWorks,
      } = latest.current;
      if (sourceId && sourceId === personalId) {
        return personal.isError ? "error" : personal.isComplete ? "ready" : "loading";
      }
      if (sourceId && sourceId === uploads?.source.id) return "ready";
      if (sourceId) {
        const work = allWorks?.find(
          (candidate) => treeRootId({ kind: "work-scratch", workId: candidate.id }) === sourceId,
        );
        const list = work
          ? ({ kind: "work-scratch", workId: work.id } as const)
          : current.sources.find((candidate) => candidate.id === sourceId)?.list;
        if (list && (list.kind === "work-scratch" || list.kind === "lineage-scratch")) {
          const session = registry?.opened(list);
          if (!session) return "loading";
          const snap = session.getSnapshot();
          return snap.status === "denied"
            ? "error"
            : listIsReadable(snap.status)
              ? "ready"
              : "loading";
        }
      }
      return current.isError ? "error" : current.isComplete ? "ready" : "loading";
    };
    return {
      label,
      resolveReference: (reference) => {
        const { trees: current, personalView: personal } = latest.current;
        if (reference.kind === "file") {
          const uploads = latest.current.flat;
          const upload = uploads?.tree.entry(reference.id);
          if (uploads && upload?.kind === "file")
            return referenceRowForFile(upload, uploads.source);
          const personalFile = personal?.tree.entry(reference.id);
          if (personal && personalFile?.kind === "file")
            return referenceRowForFile(personalFile, personal.source);
          const place = current.find(reference.id);
          const view = place ? read(place.source.id) : null;
          return place && view ? referenceRowForFile(place.file, view.source) : null;
        }
        const personalFolder = personal?.tree.entry(reference.id);
        if (personal && personalFolder?.kind === "dir")
          return referenceRowForFolder(personalFolder, personal.source);
        for (const source of current.sources) {
          const entry = current.tree(source.id)?.entry(reference.id);
          const view = read(source.id);
          if (entry?.kind === "dir" && view) return referenceRowForFolder(entry, view.source);
        }
        return null;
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
        status,
        read,
        retain,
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
  }, [accountId, label, projectId, projectPending, queryClient, registry]);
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
    const address = parseToolAddress(row.uri);
    if (!address) return [];
    const { suffix, name } = readSegment(address.path);
    const type = classifyFiletype(row.fileType);
    const base = {
      kind: "file" as const,
      entryId: row.documentId,
      documentId: row.documentId,
      parentId: chatId,
      name,
      suffix,
      extension:
        type.kind === "tracked" && type.schemaType === "document"
          ? ""
          : splitExtension(name).extension,
      path: address.path,
      uri: row.uri,
      provisionalName: false,
    };
    return [
      type.kind === "tracked"
        ? { ...base, editable: true, filetype: row.fileType, schemaType: type.schemaType }
        : {
            ...base,
            editable: false,
            disposition: type.kind === "custom" ? "custom" : "binary",
            fileType: type.kind === "unknown" ? "binary" : type.fileType,
          },
    ];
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
