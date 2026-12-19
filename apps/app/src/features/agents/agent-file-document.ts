import { type AgentFileStatus, type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import { proseName } from "@meridian/contracts/protocol";
import { useCallback } from "react";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { makeFolders, type TreeActions } from "@/core/project-tree/tree-actions";
import type { TreeView } from "@/core/project-tree/tree-view";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
export function levelFileAt(
  kind: AgentFileStatus["kind"],
  slug: string,
): { folders: string[]; leaf: string } {
  return kind === "agent"
    ? { folders: ["agents"], leaf: proseName(slug) }
    : { folders: ["skills", slug], leaf: "SKILL.md" };
}

export function makeLevelFile(
  list: TreeActions,
  view: TreeView,
  rootPath: string,
  at: { folders: string[]; leaf: string },
): { node: string } {
  const parentId = makeFolders(view, list, [rootPath, ...at.folders].join("/"));
  return list.create({ parentId, kind: "document", name: at.leaf, filetype: "markdown" });
}

export function useAgentFileDocument(projectId: string) {
  const trees = useProjectTreeViews(projectId, AGENTS_SCHEMES, {});
  const {
    space: { tree: space },
    home: { tree: home },
  } = trees;
  return useCallback(
    (level: AgentsLevel, path: string): string | null => {
      const root = agentsRootOf(level);
      const tree = root.scheme === "home" ? home : space;
      const entry = tree?.findPath(`/${[root.path, path].filter(Boolean).join("/")}`);
      return entry?.kind === "file" ? entry.documentId : null;
    },
    [home, space],
  );
}

export function useOpenAgentFile(projectId: string) {
  const documentOf = useAgentFileDocument(projectId);
  const open = useOpenInEditor(projectId);
  return (level: AgentsLevel, path: string) => {
    const documentId = documentOf(level, path);
    if (documentId) void open({ documentId, focus: true });
  };
}

const AGENTS_SCHEMES = ["space", "home"] as const;
