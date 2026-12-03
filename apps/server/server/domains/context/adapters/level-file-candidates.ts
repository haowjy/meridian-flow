import { type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import { entrySegment, readSegment } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { LIVE_TREE } from "../../tree/index.js";
import { createProjectContextDocumentStore } from "../context-document-store.js";
import type { ContextDocument } from "../ports/context-document-store.js";

export interface Candidate {
  document: ContextDocument;
  path: string;
}

export async function candidatesOf(
  db: Database,
  input: { level: AgentsLevel; userId: string; projectId?: string },
): Promise<{ byPath: Map<string, Candidate[]>; directories: string[] }> {
  const root = agentsRootOf(input.level);
  const byPath = new Map<string, Candidate[]>();
  const directories: string[] = [];
  if (input.level === "project" && !input.projectId) return { byPath, directories };
  const store = createProjectContextDocumentStore(
    db,
    input.projectId ?? "",
    root.scheme,
    input.userId,
  );
  const tree = await store.listTree(LIVE_TREE);
  const rootFolder = tree.folders.find(
    (folder) => folder.parentId === null && folder.segment === root.path,
  );
  if (!rootFolder) return { byPath, directories };

  const folders = new Map(tree.folders.map((folder) => [folder.id, folder]));
  const prefixes = new Map<string, string | null>([[rootFolder.id, ""]]);
  const prefixOf = (id: string | null): string | null => {
    if (id === null) return null;
    const known = prefixes.get(id);
    if (known !== undefined) return known;
    const folder = folders.get(id);
    if (!folder) throw new Error(`Missing Agent folder ${id}`);
    const parent = prefixOf(folder.parentId);
    const prefix = parent === null ? null : `${parent}${folder.segment}/`;
    prefixes.set(id, prefix);
    return prefix;
  };
  for (const folder of tree.folders) {
    const prefix = prefixOf(folder.id);
    if (prefix) directories.push(prefix.slice(0, -1));
  }
  for (const document of tree.documents) {
    const prefix = prefixOf(document.folderId);
    if (prefix === null) continue;
    const prose =
      document.fileType === null && document.filetype !== "source" && !document.extension;
    const { name, suffix } = readSegment(document.segment);
    const path = `${prefix}${entrySegment(prose ? `${name}.md` : name, suffix)}`;
    const group = byPath.get(path);
    if (group) group.push({ document, path });
    else byPath.set(path, [{ document, path }]);
  }
  return { byPath, directories };
}
