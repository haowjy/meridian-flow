import { matchOmittedExtension } from "@meridian/contracts";
import {
  hiddenEntry,
  type Mount,
  makeAddress,
  visibleMountedPath,
} from "@meridian/contracts/address";
import {
  type ContextSiblingPosition,
  canonicalLeaf,
  childAtSegment,
  classifyFiletype,
  type DocumentFileType,
  documentFileTypeFor,
  entryExtension,
  type Filetype,
  type ProjectContextTreeScheme,
  readSegment,
  type TrackedSchemaType,
  type TreeListRef,
} from "@meridian/contracts/protocol";
import { pathOf, ROOT, type TreeNode, type TreeProjection } from "@meridian/project-tree";

import { schemeLabel } from "@/lib/context-area";

export type TreeDestination = Readonly<{
  parentId: string;
  position?: ContextSiblingPosition;
}>;

type TreeFileBase = {
  kind: "file";
  entryId: string;
  parentId: string;
  documentId: string;
  presence?: "draft";
  name: string;
  extension: string;
  suffix?: string;
  path: string;
  uri: string;
  provisionalName: boolean;
};

export type TreeFile =
  | (TreeFileBase & { editable: true; filetype: Filetype; schemaType: TrackedSchemaType })
  | (TreeFileBase & {
      editable: false;
      disposition: "binary" | "custom";
      fileType: DocumentFileType;
      mimeType?: string;
      filetype?: Filetype;
    });

export type TreeDirectory = {
  kind: "dir";
  entryId: string;
  parentId: string | null;
  name: string;
  suffix?: string;
  path: string;
  uri: string;
};

export type TreeEntry = TreeDirectory | TreeFile;

export type TreeView = {
  list?: TreeListRef;
  root: TreeDirectory;
  children(parentId: string): readonly TreeEntry[];
  files(): readonly TreeFile[];
  findPath(path: string): TreeFile | TreeDirectory | null;
  findFolder(path: string): TreeDirectory | null;
  findDocument(documentId: string): TreeFile | null;
  findTrashedDocument?(path: string): string | null;
  trashedDocumentIds?(): readonly string[];
  entry(id: string): TreeEntry | null;
  descendants(id: string): readonly string[];
};

export function withoutSystemPaths(tree: TreeView): TreeView {
  return filterTreeListings(tree, (path) => visibleMountedPath(path.replace(/^\/+/, "")));
}

export function withoutHiddenEntries(
  tree: TreeView,
  options?: { rootPath?: string; relativePath?: (path: string) => string | undefined },
): TreeView {
  const prefix = options?.rootPath ? `${options.rootPath}/` : null;
  return filterTreeListings(tree, (path) => {
    if (prefix?.startsWith(`${path}/`)) return true;
    const relative = prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path;
    return !hiddenEntry(options?.relativePath?.(relative) ?? relative);
  });
}

function filterTreeListings(tree: TreeView, include: (path: string) => boolean): TreeView {
  const visible = ({ path }: TreeEntry) => include(path);
  return {
    ...tree,
    children: (id) => tree.children(id).filter(visible),
    files: () => tree.files().filter(visible),
  };
}

export function twinSuffix(path: string): string | undefined {
  const leaf = path.split("/").at(-1);
  return leaf ? readSegment(leaf).suffix : undefined;
}

function classification(node: TreeNode) {
  if (node.kind === "file") {
    const mimeType = node.blob?.mime ?? "application/octet-stream";
    return {
      editable: false as const,
      disposition: "binary" as const,
      fileType: documentFileTypeFor({ filetype: null, mimeType }) ?? ("binary" as const),
      mimeType,
    };
  }
  const classified = classifyFiletype(node.filetype);
  if (classified.kind === "tracked")
    return {
      editable: true as const,
      filetype: node.filetype as Filetype,
      schemaType: classified.schemaType,
    };
  if (classified.kind === "custom")
    return {
      editable: false as const,
      disposition: "custom" as const,
      fileType: classified.fileType,
      filetype: node.filetype as Filetype,
    };
  return {
    editable: false as const,
    disposition: "binary" as const,
    fileType: "binary" as const,
  };
}

export function buildTreeView(input: {
  list?: TreeListRef;
  projection: TreeProjection;
  liveProjection?: TreeProjection;
  scheme: ProjectContextTreeScheme;
  id: string;
  mount?: Mount;
}): TreeView {
  const { projection, scheme, id: sourceId, mount = { kind: scheme } } = input;
  const isDraftOnly = (id: string) => {
    if (!input.liveProjection) return false;
    const live = input.liveProjection.nodes.get(id);
    return !live || live.trashed || live.purged;
  };
  const uriOf = (path: string) => makeAddress(mount, path.replace(/^\/+/, "")).normalized || ".";
  const root: TreeDirectory = {
    kind: "dir",
    entryId: sourceId,
    parentId: null,
    name: schemeLabel(scheme),
    path: "/",
    uri: uriOf(""),
  };

  type ContentNode = TreeNode & { kind: Exclude<TreeNode["kind"], "mount"> };
  const shown = (node: TreeNode | undefined): node is ContentNode =>
    node !== undefined && node.kind !== "mount" && !node.trashed && !node.purged;
  const parentIdOf = (node: TreeNode) => (node.parent === ROOT ? sourceId : node.parent);

  const entryCache = new Map<string, TreeEntry>();
  const entryOf = (node: ContentNode): TreeEntry => {
    const cached = entryCache.get(node.id);
    if (cached) return cached;
    const path = pathOf(projection, node);
    const built: TreeEntry =
      node.kind === "folder"
        ? {
            kind: "dir",
            entryId: node.id,
            parentId: parentIdOf(node),
            name: node.name,
            ...(node.suffix ? { suffix: node.suffix } : {}),
            path,
            uri: uriOf(path),
          }
        : {
            kind: "file",
            entryId: node.id,
            parentId: parentIdOf(node),
            documentId: node.id,
            ...(isDraftOnly(node.id) ? { presence: "draft" as const } : {}),
            name: node.name,
            extension: entryExtension(node),
            ...(node.suffix ? { suffix: node.suffix } : {}),
            path,
            uri: uriOf(path),
            provisionalName: node.provisional,
            ...classification(node),
          };
    entryCache.set(node.id, built);
    return built;
  };

  const childrenOfParent = (parentId: string): ContentNode[] =>
    (projection.children.get(parentId === sourceId ? ROOT : parentId) ?? []).filter(shown);
  const folderAt = (segments: readonly string[]): string | null => {
    let at = sourceId;
    for (const segment of segments) {
      const folder = childAtSegment(childrenOfParent(at), segment, "folder");
      if (!folder) return null;
      at = folder.id;
    }
    return at;
  };
  const everyShown = (): ContentNode[] => [...projection.nodes.values()].filter(shown);

  const files = () =>
    everyShown().flatMap((node) => (node.kind === "folder" ? [] : [entryOf(node) as TreeFile]));
  const findDocument = (documentId: string) => {
    const node = projection.nodes.get(documentId);
    return shown(node) && node.kind !== "folder" ? (entryOf(node) as TreeFile) : null;
  };
  let trashedCache: readonly { documentId: string; folder: string; leaf: string }[] | null = null;
  const trashedDocuments = () => {
    if (trashedCache) return trashedCache;
    const seen = new Set<string>();
    const list: { documentId: string; folder: string; leaf: string }[] = [];
    for (const entry of [...(projection.trash ?? [])].reverse()) {
      for (const id of [entry.node, ...entry.cascade]) {
        if (seen.has(id)) continue;
        seen.add(id);
        const node = projection.nodes.get(id);
        if (!node?.trashed || node.purged || (node.kind !== "document" && node.kind !== "file"))
          continue;
        const full = pathOf(projection, node).replace(/^\/+/, "");
        const slash = full.lastIndexOf("/");
        list.push({
          documentId: node.id,
          folder: slash >= 0 ? full.slice(0, slash) : "",
          leaf: full.slice(slash + 1),
        });
      }
    }
    trashedCache = list;
    return list;
  };
  const findTrashedDocument = (path: string): string | null => {
    const clean = path.replace(/^\/+/, "");
    const slash = clean.lastIndexOf("/");
    const folder = slash >= 0 ? clean.slice(0, slash) : "";
    const leaf = clean.slice(slash + 1);
    if (!leaf) return null;
    const candidates = trashedDocuments().filter((entry) => entry.folder === folder);
    if (candidates.length === 0) return null;
    const canonical = canonicalLeaf(leaf);
    const match =
      candidates.find((entry) => entry.leaf === leaf) ??
      candidates.find((entry) => entry.leaf === canonical) ??
      matchOmittedExtension(candidates, leaf, (entry) => entry.leaf);
    return match?.documentId ?? null;
  };

  return {
    list: input.list,
    root,
    children: (parentId) => childrenOfParent(parentId).map(entryOf),
    files,
    entry: (id) => {
      const node = projection.nodes.get(id);
      return shown(node) ? entryOf(node) : null;
    },
    descendants: (id) => {
      const out: string[] = [];
      const walk = (parentId: string) => {
        for (const child of childrenOfParent(parentId)) {
          out.push(child.id);
          if (child.kind === "folder") walk(child.id);
        }
      };
      walk(id);
      return out;
    },
    findPath: (path) => {
      const segments = path.split("/").filter(Boolean);
      const leaf = segments.pop();
      if (leaf === undefined) return null;
      const parentId = folderAt(segments);
      if (parentId === null) return null;
      const kids = childrenOfParent(parentId);
      const alias = childAtSegment(kids, canonicalLeaf(leaf));
      const found = childAtSegment(kids, leaf) ?? (alias?.kind === "folder" ? undefined : alias);
      return found ? (entryOf(found) as TreeFile | TreeDirectory) : null;
    },
    findFolder: (path) => {
      const id = folderAt(path.split("/").filter(Boolean));
      const node = id === null ? undefined : projection.nodes.get(id);
      return id === sourceId ? root : shown(node) ? (entryOf(node) as TreeDirectory) : null;
    },
    findDocument,
    findTrashedDocument,
    trashedDocumentIds: () => trashedDocuments().map((entry) => entry.documentId),
  };
}
