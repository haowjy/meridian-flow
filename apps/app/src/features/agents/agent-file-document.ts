import { type AgentFileStatus, type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import { packageDocumentFilename, renderFilename } from "@meridian/contracts/protocol";
import { useCallback } from "react";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { makeFolders, type TreeActions } from "@/core/project-tree/tree-actions";
import type { TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { writeFirstText } from "./agent-file-template";

export function findAgentFolder(tree: TreeView | null, level: AgentsLevel, relativePath?: string) {
  if (!tree) return null;
  const rootPath = `/${agentsRootOf(level).path}`;
  const rel = relativePath?.replace(/\/+$/, "");
  const fullPath = rel ? `${rootPath}/${rel}` : rootPath;
  return tree.findFolder(fullPath);
}

export function copyBuiltinToProject({
  file,
  text,
  projectId,
  projectTree,
  actions,
  registry,
}: {
  file: Pick<AgentFileStatus, "kind" | "slug">;
  text: string;
  projectId: string;
  projectTree: TreeView;
  actions: TreeActions;
  registry: Parameters<typeof writeFirstText>[0];
}): { kind: "existing"; file: TreeFile } | { kind: "created"; documentId: string } {
  const at = levelFileAt(file.kind, file.slug);
  const rootPath = `/${agentsRootOf("project").path}`;
  const existing = projectTree.findPath([rootPath, ...at.folders, at.leaf].join("/"));
  if (existing?.kind === "file") {
    return { kind: "existing", file: existing };
  }
  const made = makeLevelFile(actions, projectTree, rootPath, at);
  void writeFirstText(registry, projectId, made.node, text);
  return { kind: "created", documentId: made.node };
}

export function levelFileAt(
  kind: AgentFileStatus["kind"],
  slug: string,
): { folders: string[]; leaf: string } {
  return kind === "agent"
    ? { folders: ["agents"], leaf: `${slug}.md` }
    : { folders: ["skills", slug], leaf: "SKILL.md" };
}

export function makeLevelFile(
  list: TreeActions,
  view: TreeView,
  rootPath: string,
  at: { folders: string[]; leaf: string },
): { node: string } {
  const parentId = makeFolders(view, list, [rootPath, ...at.folders].join("/"));
  const filename = packageDocumentFilename(at.leaf);
  if (!filename.ok) throw new Error(filename.error.message);
  const { name, extension, filetype } = filename.value;
  return list.create({
    parentId,
    kind: "document",
    name: renderFilename(name, extension),
    filetype,
  });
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
