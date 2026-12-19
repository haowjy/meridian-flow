import { type Mount, makeAddress, parseToolAddress } from "@meridian/contracts/address";
import { validateContextEntryName } from "@meridian/contracts/context-entry-validation";
import { proseName, sourcePathOf } from "@meridian/contracts/protocol";
import { useCallback, useMemo, useState } from "react";
import { useLineage } from "@/client/query/useLineageTitle";
import {
  scratchListOf,
  type TreeOwner,
  type TreeViewResult,
  useProjectTreeViews,
} from "@/client/query/useProjectTree";
import { useTreeActions } from "@/client/query/useTreeActions";
import { useWorks } from "@/client/query/useWorks";
import {
  type CreatableLinkScheme,
  isCreatableLinkScheme,
  linkedDocumentName,
} from "@/core/editor/links";
import { makeFolders, type TreeActions } from "@/core/project-tree/tree-actions";
import { type TreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import type { TreeView } from "@/core/project-tree/tree-view";

const CREATABLE_LINK_SCHEMES = [
  "space",
  "home",
  "scratch",
] as const satisfies readonly CreatableLinkScheme[];

export type ScratchLinkOwner = Extract<Mount, { kind: "scratch" }>["owner"];

export type LinkCreationTarget = {
  scheme: CreatableLinkScheme;
  folderPath: string;
  name: string;
  provisional?: boolean;
  scratchOwner?: ScratchLinkOwner;
};

export type ScratchTargetScope = {
  workId?: string | null;
  rootThreadId?: string | null;
  owner?: ScratchLinkOwner;
};

export type CreatedLinkedDocument = {
  node: string;
  path: string;
  uri: string;
};

export function linkCreationTarget(address: string | null): LinkCreationTarget | null {
  if (!address) return null;
  const parsed = parseToolAddress(address);
  const location = parsed && sourcePathOf(parsed);
  if (!parsed || !location) return null;
  const { scheme, path } = location;
  if (!isCreatableLinkScheme(scheme)) return null;
  const folders = path.split("/");
  const leaf = folders.pop();
  if (!leaf) return null;
  const name = linkedDocumentName(leaf);
  if (!name) return null;
  if (![...folders, name].every((segment) => validateContextEntryName(segment).ok)) return null;
  const scratchOwner = parsed.mount.kind === "scratch" ? parsed.mount.owner : undefined;
  return {
    scheme,
    folderPath: folders.join("/"),
    name,
    ...(scratchOwner ? { scratchOwner } : {}),
  };
}

export type CreateLinkedDocument = {
  create(target: LinkCreationTarget): CreatedLinkedDocument | null;
  failed: boolean;
  trees: Record<CreatableLinkScheme, TreeViewResult>;
  hasScratchTarget: boolean;
};

export function useCreateLinkedDocument(
  projectId: string | null,
  options?: { version?: TreeVersion; scratch?: ScratchTargetScope },
): CreateLinkedDocument {
  const shown = useTreeVersion();
  const acting = options?.version ?? shown;
  const scratch = options?.scratch;
  const explicitOwner = scratch?.owner;
  const { works, noWork } = useWorks(projectId ?? "", {
    enabled: projectId !== null && (explicitOwner?.kind === "work" || Boolean(scratch?.workId)),
  });
  const lineage = useLineage(
    projectId,
    explicitOwner?.kind === "chat" ? { rootThreadRef: explicitOwner.chatRef } : null,
  );
  const scratchOwner = useMemo<TreeOwner>(() => {
    if (explicitOwner?.kind === "work") {
      const work = works?.find(
        (candidate) => candidate.handle === explicitOwner.workHandle && !candidate.isNoWork,
      );
      return { workId: work?.id ?? null, rootThreadId: null };
    }
    if (explicitOwner?.kind === "chat") {
      return {
        workId: null,
        rootThreadId: lineage?.rootThreadId ?? null,
        rootThreadRef: explicitOwner.chatRef,
      };
    }
    if (scratch?.rootThreadId) return { workId: null, rootThreadId: scratch.rootThreadId };
    if (scratch?.workId && scratch.workId !== noWork?.id)
      return { workId: scratch.workId, rootThreadId: null };
    return { workId: null, rootThreadId: null };
  }, [
    explicitOwner,
    works,
    lineage?.rootThreadId,
    scratch?.rootThreadId,
    scratch?.workId,
    noWork?.id,
  ]);

  const trees = useProjectTreeViews(projectId ?? "", CREATABLE_LINK_SCHEMES, {
    enabled: projectId !== null,
    version: acting,
    ...scratchOwner,
  });
  const scratchList = projectId !== null ? scratchListOf(scratchOwner) : null;
  const projectActions = useTreeActions({ kind: "project", projectId }, acting);
  const accountActions = useTreeActions({ kind: "account" });
  const scratchActions = useTreeActions(scratchList);
  const [failed, setFailed] = useState(false);

  const create = useCallback(
    (target: LinkCreationTarget) => {
      const tree = trees[target.scheme].tree;
      const actions =
        target.scheme === "home"
          ? accountActions
          : target.scheme === "scratch"
            ? scratchActions
            : projectActions;
      const made = tree && createAt(tree, actions, target);
      setFailed(made === null);
      return made;
    },
    [accountActions, projectActions, scratchActions, trees],
  );

  return { create, failed, trees, hasScratchTarget: scratchList !== null };
}

function createAt(
  tree: TreeView,
  actions: TreeActions,
  target: LinkCreationTarget,
): CreatedLinkedDocument | null {
  const parentId = makeFolders(tree, actions, target.folderPath);
  const { node, path } = actions.create({
    parentId,
    name: proseName(target.name),
    kind: "document",
    ...(target.provisional ? { provisional: true } : {}),
  });
  if (!path) return null;
  const mount = parseToolAddress(tree.root.uri)?.mount;
  const uri = mount ? makeAddress(mount, path.replace(/^\/+/, "")).normalized : path;
  return { node, path, uri };
}
