import { isAgentPackagePath } from "@meridian/contracts/agents";
import {
  deleteCovering,
  pathOf,
  ROOT,
  type TreeNode,
  type TreeProjection,
} from "@meridian/project-tree";
import type { TreeListSnapshot } from "./tree-list-session";

export type DocumentStanding =
  | { kind: "waiting" }
  | { kind: "in-tree"; node: TreeNode }
  | {
      kind: "in-trash";
      mount?: "space" | "home";
      node: TreeNode;
      folders: readonly string[];
      entry: string;
    }
  | { kind: "deleted"; node: TreeNode }
  | { kind: "purged" }
  | { kind: "not-in-list" }
  | { kind: "in-draft"; draftId: string; node: TreeNode };

const ANSWERS: ReadonlySet<TreeListSnapshot["status"]> = new Set([
  "synced",
  "offline",
  "broken",
  "unauthenticated",
]);

export const listIsReadable = (status: TreeListSnapshot["status"]) => ANSWERS.has(status);

type ListStanding = {
  snapshot: TreeListSnapshot;
  projection: TreeProjection;
  replayDraft?: (draftId: string) => TreeProjection;
};

export function standingIn(
  { snapshot, projection, replayDraft }: ListStanding,
  documentId: string,
  draftId?: string,
  scheme?: "space" | "home",
): DocumentStanding {
  const node = projection.nodes.get(documentId);
  if (!node) {
    if (projection.gone.has(documentId)) return { kind: "purged" };
    const owner = draftId ?? projection.withdrawn.get(documentId);
    if (owner) {
      const held = replayDraft?.(owner).nodes.get(documentId);
      if (held && !held.trashed && !held.purged)
        return { kind: "in-draft", draftId: owner, node: held };
    }
    return listIsReadable(snapshot.status) ? { kind: "not-in-list" } : { kind: "waiting" };
  }
  if (node.purged) return { kind: "purged" };
  if (!node.trashed) return { kind: "in-tree", node };
  if (scheme && isAgentPackagePath(scheme, pathOf(projection, node)))
    return { kind: "deleted", node };
  const entry = deleteCovering(projection, documentId);
  return {
    kind: "in-trash",
    node,
    folders: foldersAbove(projection, node),
    entry: entry?.node ?? documentId,
  };
}

export function standingAcross(
  project: ListStanding,
  account: ListStanding,
  documentId: string,
  draftId?: string,
): DocumentStanding {
  const answer = standingIn(project, documentId, draftId, "space");
  if (answer.kind !== "not-in-list")
    return answer.kind === "in-trash" ? { ...answer, mount: "space" } : answer;
  const there = standingIn(account, documentId, draftId, "home");
  if (there.kind === "waiting") return there;
  return there.kind === "not-in-list"
    ? answer
    : there.kind === "in-trash"
      ? { ...there, mount: "home" }
      : there;
}

export function foldersAbove(projection: TreeProjection, node: TreeNode): string[] {
  const names: string[] = [];
  for (
    let at = projection.nodes.get(node.parent);
    at && node.parent !== ROOT;
    at = at.parent === ROOT ? undefined : projection.nodes.get(at.parent)
  )
    names.unshift(at.name);
  return names;
}
