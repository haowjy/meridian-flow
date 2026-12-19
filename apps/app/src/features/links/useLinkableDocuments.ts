import type { Filetype } from "@meridian/contracts/protocol";
import { entryTitle } from "@meridian/contracts/protocol";
import { useMemo, useRef } from "react";
import { useLinkResolutionEpoch } from "@/client/query/link-resolution-epoch";
import { useChatUploads } from "@/client/query/useChatUploads";
import { useProjectTreeViews, useTreeList } from "@/client/query/useProjectTree";
import type { LinkAssignmentDocument } from "@/core/editor/links";
import { draftTreeVersion } from "@/core/project-tree/tree-version";
import type { TreeView } from "@/core/project-tree/tree-view";

import { LINKABLE_SCHEMES, linkableScopes } from "./linkable-scopes";

export type LinkableDocument = LinkAssignmentDocument & {
  title: string;
  workId: string | null;
  rootThreadId?: string;
  filetype?: Filetype;
  file?: { fileType: string; mimeType: string | null };
};

export type LinkableFolder = { folderId: string; title: string; uri: string };

export type LinkableDocumentIndex = {
  readonly documents: readonly LinkableDocument[];
  readonly folders: readonly LinkableFolder[];
  readonly trees: readonly TreeView[];
  readonly revision: string;
  readonly resolutionEpoch: number;
  readonly complete: boolean;
};

export function useLinkableDocuments({
  projectId,
  workId,
  rootThreadId,
  chatThreadId,
  draftId,
}: {
  projectId: string | null;
  workId?: string | null;
  rootThreadId?: string | null;
  chatThreadId?: string | null;
  draftId?: string | null;
}): LinkableDocumentIndex {
  const resolutionEpoch = useLinkResolutionEpoch(projectId);
  const prior = useRef<LinkableDocumentIndex | null>(null);
  const scopes = linkableScopes({ projectId, workId: workId ?? null, rootThreadId, chatThreadId });
  const scopedWorkId = scopes?.workId ?? null;
  const scopedRootThreadId = scopes?.rootThreadId ?? null;
  const views = useProjectTreeViews(scopes?.projectId ?? "", LINKABLE_SCHEMES, {
    enabled: scopes !== null,
    version: draftId ? draftTreeVersion(draftId) : undefined,
    workId: scopedRootThreadId ? null : scopedWorkId,
    rootThreadId: scopedRootThreadId,
  });

  const projectTreeVersion = useTreeList(
    scopes ? { kind: "project", projectId: scopes.projectId } : null,
  ).snapshot?.version;
  const { uploads, isLoading } = useChatUploads(scopes?.projectId ?? "", scopes?.chatThreadId);

  return useMemo(() => {
    const documents: LinkableDocument[] = [];
    const folders: LinkableFolder[] = [];
    const trees: TreeView[] = [];
    let complete = scopes !== null && !isLoading;
    for (const scheme of LINKABLE_SCHEMES) {
      const { tree, isComplete } = views[scheme];
      complete &&= isComplete;
      if (!tree) continue;
      trees.push(tree);
      documents.push(
        ...(scheme === "scratch"
          ? linkableDocuments(tree, scopedRootThreadId ? null : scopedWorkId, scopedRootThreadId)
          : linkableDocuments(tree, null)),
      );
      folders.push(...linkableFolders(tree));
    }
    for (const upload of uploads)
      documents.push({
        documentId: upload.documentId,
        title: upload.name,
        uri: upload.uri,
        workId: null,
        ...(upload.fileKind === "asset" && upload.fileType
          ? { file: { fileType: upload.fileType, mimeType: null } }
          : {}),
      });
    const next = {
      documents,
      folders,
      trees,
      revision: `${projectTreeVersion ?? ""}\n${treeRevision(documents, folders, trees)}`,
      resolutionEpoch,
      complete,
    };
    if (
      prior.current?.revision === next.revision &&
      prior.current.complete === next.complete &&
      prior.current.resolutionEpoch === resolutionEpoch
    )
      return prior.current;
    prior.current = next;
    return next;
  }, [
    views,
    scopes,
    scopedWorkId,
    scopedRootThreadId,
    resolutionEpoch,
    uploads,
    isLoading,
    projectTreeVersion,
  ]);
}

function treeRevision(
  documents: readonly LinkableDocument[],
  folders: readonly LinkableFolder[],
  trees: readonly TreeView[],
): string {
  return [
    ...documents.map((entry) => `${entry.documentId} ${entry.presence ?? "live"} ${entry.uri}`),
    ...folders.map((entry) => `${entry.folderId} ${entry.uri}/`),
    ...trees.flatMap((tree) => (tree.trashedDocumentIds?.() ?? []).map((id) => `trash:${id}`)),
  ].join("\n");
}

function linkableFolders(tree: TreeView): LinkableFolder[] {
  const folders: LinkableFolder[] = [];
  const walk = (parentId: string) => {
    for (const node of tree.children(parentId)) {
      if (node.kind !== "dir") continue;
      folders.push({ folderId: node.entryId, title: node.name, uri: node.uri });
      walk(node.entryId);
    }
  };
  walk(tree.root.entryId);
  return folders;
}

function linkableDocuments(
  tree: TreeView,
  workId: string | null,
  rootThreadId?: string | null,
): LinkableDocument[] {
  return tree.files().map((node) => ({
    documentId: node.documentId,
    ...(node.presence ? { presence: node.presence } : {}),
    title: entryTitle(node),
    uri: node.uri,
    workId,
    ...(rootThreadId ? { rootThreadId } : {}),
    ...(node.editable
      ? { filetype: node.filetype }
      : { file: { fileType: node.fileType, mimeType: node.mimeType ?? null } }),
  }));
}
