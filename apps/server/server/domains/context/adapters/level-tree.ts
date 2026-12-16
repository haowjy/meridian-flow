import { packageDocumentFilename, packageFileSegment } from "@meridian/contracts/protocol";
import { LIVE_TREE } from "../../tree/index.js";
import type { ContextDocument, ContextDocumentStore } from "../ports/context-document-store.js";

export async function levelTree(store: ContextDocumentStore, root: string) {
  const tree = await store.listTree(LIVE_TREE);
  const folders = new Map(tree.folders.map((folder) => [folder.id, folder]));
  const rootFolder = tree.folders.find(
    (folder) => folder.parentId === null && folder.segment === root,
  );
  const prefixes = new Map<string, string | null>(rootFolder ? [[rootFolder.id, ""]] : []);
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

  const directoryIds = new Map<string, string>();
  const byPath = new Map<string, ContextDocument[]>();
  const blocked = new Set<string>();
  const rootBlocked = tree.documents.some(
    (document) => document.folderId === null && document.segment === root,
  );
  if (rootFolder) {
    for (const folder of tree.folders) {
      const prefix = prefixOf(folder.id);
      if (prefix) directoryIds.set(prefix.slice(0, -1), folder.id);
    }
    for (const document of tree.documents) {
      const prefix = prefixOf(document.folderId);
      if (prefix === null) continue;
      const prose = document.fileType === null && document.filetype === "markdown";
      const segment = document.segment;
      // Prose also occupies its tree name; the .md spelling is the package's text path.
      if (prose) blocked.add(prefix + segment);
      const path = prefix + (prose ? packageFileSegment(segment, document.filetype) : segment);
      const group = byPath.get(path);
      if (group) group.push(document);
      else byPath.set(path, [document]);
    }
  }

  return {
    byPath,
    directoryIds,
    classify(path: string) {
      const obstructed = { kind: "obstructed" } as const;
      if (rootBlocked) return obstructed;
      const parts = path.split("/");
      for (let i = 1; i < parts.length; i++) {
        const ancestor = parts.slice(0, i).join("/");
        if (byPath.has(ancestor) || blocked.has(ancestor)) return obstructed;
      }
      if (directoryIds.has(path) || blocked.has(path)) return obstructed;
      const found = byPath.get(path);
      if (!found) {
        const leaf = parts[parts.length - 1];
        const filename = packageDocumentFilename(leaf);
        if (!filename.ok) return obstructed;
        if (filename.value.filetype === "markdown") {
          const stem = path.slice(0, -leaf.length) + filename.value.name;
          if (blocked.has(stem) || byPath.has(stem) || directoryIds.has(stem)) return obstructed;
        }
        return { kind: "absent" } as const;
      }
      const [document] = found;
      return found.length === 1 &&
        document.fileType === null &&
        (document.filetype === "source" || document.filetype === "markdown")
        ? { kind: "text" as const, document }
        : obstructed;
    },
  };
}
