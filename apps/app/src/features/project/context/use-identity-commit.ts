import { t } from "@lingui/core/macro";
import {
  type NamedRow,
  type ProjectContextTreeScheme,
  sourceAddress,
  storedFilename,
} from "@meridian/contracts/protocol";
import {
  type ContextRouteRequest,
  contextRouteRequest,
} from "@/client/project-shell/project-route";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { type OpenDocument, type OpenDocumentOwner, replaceOwner } from "@/client/stores";
import { useTreeVersion } from "@/core/project-tree/tree-version";
import type { TreeFile } from "@/core/project-tree/tree-view";
import type { OpenContextOptions } from "../routing/ProjectNavigationContext";
import { joinContextEntryPath } from "./context-entry-name";
import { useEntryActions } from "./entry-drag/entry-actions";
import { sameTreeList } from "./entry-drag/move-plan";
import { type DesiredIdentity, identityDestination, tabLocation } from "./identity-location";

const EDITOR_SCHEMES = ["space", "space", "home", "space", "space", "scratch"] as const;

export type IdentityCommitTarget = DesiredIdentity;
export type { DesiredIdentity, IdentityDestination } from "./identity-location";

export type IdentityCommitOutcome = { status: "committed" } | { status: "error"; message: string };

export type IdentityCommitted = {
  scheme: ProjectContextTreeScheme;
  path: string;
  name: string;
} & OpenDocumentOwner;

export type IdentityCommitOwnership = {
  isLatest: boolean;
  document: OpenDocument;
};

export function identityCommitMayNavigate(
  ownership: IdentityCommitOwnership,
  activeDocumentId: string | null | undefined,
  committedDocumentId: string,
): boolean {
  return ownership.isLatest && activeDocumentId === committedDocumentId;
}

export function identityCommitRoute(
  documentId: string,
  next: Pick<IdentityCommitted, "scheme" | "path" | "workId" | "rootThreadId">,
): { request: ContextRouteRequest; options: OpenContextOptions } {
  return {
    request: contextRouteRequest({ ...next, documentId }),
    options: { replace: true },
  };
}

type IdentityCommitPlan = { kind: "no-op" } | { kind: "commit"; desired: DesiredIdentity };

export function deriveIdentityCommitPlan(
  tab: OpenDocument,
  target: DesiredIdentity,
  editorWorkId: string | null,
  row?: NamedRow,
): IdentityCommitPlan {
  const location = tabLocation(tab);
  const destination = identityDestination(location, editorWorkId, target.destination);
  const stored = storedFilename(
    target.name,
    row,
    sourceAddress(
      destination.scheme,
      joinContextEntryPath(destination.folderPath, target.name.trim()),
    ),
  );
  const desired = {
    destination,
    name: stored.ok ? stored.name : target.name.trim(),
  };

  const current = identityDestination(location, editorWorkId);
  const sameDestination =
    desired.destination.scheme === current.scheme &&
    desired.destination.folderPath === current.folderPath &&
    desired.destination.workId === current.workId &&
    desired.destination.rootThreadId === current.rootThreadId;
  const sameName = desired.name === location.leaf;
  if (sameDestination && sameName) {
    return location.provisional ? { kind: "commit", desired } : { kind: "no-op" };
  }
  return { kind: "commit", desired };
}

export function useIdentityCommit({
  projectId,
  document,
  editorWorkId,
  onCommitted,
}: {
  projectId: string;
  document: OpenDocument;
  editorWorkId: string | null;
  onCommitted: (
    documentId: string,
    next: IdentityCommitted,
    ownership: IdentityCommitOwnership,
  ) => void;
}): {
  file: TreeFile | null;
  commit: (target: DesiredIdentity) => Promise<IdentityCommitOutcome>;
} {
  const lists = useEntryActions(projectId);
  const location = tabLocation(document);
  const trees = useProjectTreeViews(projectId, EDITOR_SCHEMES, {
    workId: location.workId ?? editorWorkId,
    rootThreadId: location.rootThreadId,
    version: useTreeVersion(),
  });
  const from = trees[location.scheme as (typeof EDITOR_SCHEMES)[number]]?.tree;
  const file = from?.findDocument(document.documentId) ?? null;
  async function commit(target: DesiredIdentity): Promise<IdentityCommitOutcome> {
    try {
      const plan = deriveIdentityCommitPlan(document, target, editorWorkId, file ?? undefined);
      if (plan.kind === "no-op") return { status: "committed" };
      const destination = plan.desired.destination;
      const into = trees[destination.scheme as (typeof EDITOR_SCHEMES)[number]].tree;
      if (!from || !into || !file || !sameTreeList(from, into))
        throw new Error("Document is not in the list");
      const actions = lists.inList(from.list);
      const parentId = destination.parentId ?? into.findFolder(destination.folderPath)?.entryId;
      if (!parentId) throw new Error("Destination folder is unavailable");

      const moved = parentId !== file.parentId;
      if (moved) actions.move(file.entryId, parentId);
      const stored = storedFilename(
        plan.desired.name,
        file,
        sourceAddress(
          destination.scheme,
          joinContextEntryPath(destination.folderPath, plan.desired.name),
        ),
      );
      const renamed =
        plan.desired.name !== file.name || file.provisionalName
          ? actions.rename(
              file.entryId,
              plan.desired.name,
              (stored.ok ? stored.filename.filetype : null) ?? undefined,
            )
          : { name: file.name };
      const path = actions.pathOf(file.entryId);
      if (!path) throw new Error("Document is not in the list");
      onCommitted(
        document.documentId,
        {
          scheme: destination.scheme,
          path,
          name: renamed.name,
          ...replaceOwner(destination),
        },
        { isLatest: true, document },
      );
      return { status: "committed" };
    } catch {
      return { status: "error", message: t`Couldn't save this document's home` };
    }
  }
  return { file, commit };
}
