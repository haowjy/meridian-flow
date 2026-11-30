import { type CatalogDocument, matchOmittedExtension, parseContextUri } from "@meridian/contracts";
import {
  addressCandidates,
  childAtSegment,
  readSegment,
  type Walkable,
} from "@meridian/contracts/protocol";
import {
  createHolderLinkScope,
  type HolderCatalog,
  type HolderLinkScope,
} from "@meridian/markup/links";
import type { DocumentLinksPort } from "./document-links.js";

export interface StaticDocumentCatalog {
  projectId: string;
  documents: readonly CatalogDocument[];
}

export function createStaticDocumentLinks(
  catalog: StaticDocumentCatalog = { projectId: "static", documents: [] },
): DocumentLinksPort {
  const scopeFor = (documentId: string): HolderLinkScope =>
    createHolderLinkScope(
      {
        uri: catalog.documents.find((entry) => entry.documentId === documentId)?.uri ?? null,
        projectId: catalog.projectId,
        view: { kind: "live" },
      },
      staticHolderCatalog(catalog),
      () => {},
    );
  return {
    async prepare() {},
    scopeFor,
    async registerAhead() {},
  };
}

function staticHolderCatalog(catalog: StaticDocumentCatalog): HolderCatalog {
  const present = () => catalog.documents.filter((entry) => entry.presence !== "deleted");
  const reachable = (entry: CatalogDocument) => entry.readable && entry.nameable;
  return {
    document: (id) => catalog.documents.find((entry) => entry.documentId === id) ?? null,
    folder: () => null,
    folderAt: () => null,
    settlement: () => null,
    documentAt: (uri) => catalogTree(present()).documentAt(uri),
    documentFor: (uri) => catalogTree(present().filter(reachable)).documentAt(uri),
    assetAddress: () => null,
    assetFor: () => null,
  };
}

type CatalogNode = Walkable & { children: CatalogNode[]; document?: CatalogDocument };

function catalogTree(documents: readonly CatalogDocument[]) {
  const dirs = new Map<string, CatalogNode>();
  const sourceOf = (parsed: Extract<ReturnType<typeof parseContextUri>, { ok: true }>) =>
    JSON.stringify([parsed.value.scheme, parsed.value.authority]);
  const dirAt = (source: string, path: string): CatalogNode => {
    const key = `${source}\0${path}`;
    let node = dirs.get(key);
    if (!node) {
      const slash = path.lastIndexOf("/");
      const { name, suffix } = readSegment(path.slice(slash + 1));
      node = { id: suffix ?? key, kind: "folder", name, suffix, trashed: false, children: [] };
      if (path !== "") dirAt(source, path.slice(0, Math.max(slash, 0))).children.push(node);
      dirs.set(key, node);
    }
    return node;
  };
  const leafOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
  for (const document of documents) {
    const parsed = parseContextUri(document.uri);
    if (!parsed.ok) continue;
    const { name, suffix } = readSegment(leafOf(parsed.value.path));
    dirAt(sourceOf(parsed), dirOf(parsed.value.path)).children.push({
      id: document.documentId,
      kind: "document",
      name,
      suffix,
      trashed: false,
      children: [],
      document,
    });
  }
  const walk = (source: string, segments: readonly string[]): CatalogNode | undefined => {
    let at = dirs.get(`${source}\0`);
    for (const segment of segments) {
      at = at && childAtSegment(at.children, segment, "folder");
    }
    return at;
  };
  return {
    documentAt(uri: string): CatalogDocument | null {
      const parsed = parseContextUri(uri);
      if (!parsed.ok) return null;
      const segments = parsed.value.path.split("/");
      const leaf = segments.pop() as string;
      const folder = walk(sourceOf(parsed), segments);
      if (!folder) return null;
      for (const candidate of addressCandidates(leaf)) {
        const found = childAtSegment(folder.children, candidate);
        if (found?.document) return found.document;
      }
      return (
        matchOmittedExtension(
          folder.children.filter((node) => node.document),
          leaf,
          (node) => (node.suffix === undefined ? node.name : `${node.name}~${node.suffix}`),
        )?.document ?? null
      );
    },
  };
}
