import {
  EXPORT_WORKS_FOLDER,
  IMPORT_ADMISSION,
  type ImportArea,
  type ImportEntryReason,
  type ImportSelection,
  type ImportUnreadableReason,
  importNodeId,
  importPathDisposition,
} from "@meridian/contracts";
import type { Filetype } from "@meridian/contracts/protocol";
import { renderFilename } from "@meridian/contracts/protocol";
import { readExportMarker } from "./export-marker.js";
import { type ImportRootSettings, rootSettings } from "./link-index.js";
import type { FileReceipt } from "./receipt.js";

export type DerivedFolderSelection = {
  rootId: number;
  path: string;
  derivedFrom: string;
  derivedRole: "epub_folder";
  derivedParentId: string;
  derivedOrder: number;
  derivedName: string;
};

export type ReceiptSelection = Omit<ImportSelection, "entries"> & {
  derivedFolders?: DerivedFolderSelection[];
  entries: (ImportSelection["entries"][number] &
    Pick<FileReceipt, "sha256" | "aliases" | "facts"> & {
      derivedFrom?: string;
      derivedRole?: "asset" | "epub_folder" | "epub_chapter";
      derivedParentId?: string;
      derivedOrder?: number;
    })[];
};

export const derivedNodePath = (parentId: string, path: string) => `${parentId}/${path}`;
export interface PlannedNode {
  id: string;
  area?: ImportArea;
  parentId: string | null;
  rootId: number;
  entryId: number | null;
  path: string;
  filename: string;
  segment?: string;
  name: string;
  extension: string;
  kind: "folder" | "note" | "docx" | "epub" | "code" | "binary";
  filetype: Filetype;
  size: number;
  sha256: string;
  mimeType: string;
  state: "planned" | "skipped";
  reason: ImportEntryReason | null;
  reasonParams?: { readReason: ImportUnreadableReason };
  aliases?: string[];
  order?: number;
}
export interface PlannedRoot {
  rootId: number;
  kind: "folder" | "file";
  name: string;
  settings: ImportRootSettings;
}
export function plannedRoots(manifest: ImportSelection): PlannedRoot[] {
  return manifest.roots.map(({ rootId, kind, name, appJson }) => ({
    rootId,
    kind,
    name,
    settings: rootSettings(appJson),
  }));
}
export function codePointOrder(a: string, b: string): number {
  const left = Array.from(a, (character) => character.codePointAt(0) ?? 0);
  const right = Array.from(b, (character) => character.codePointAt(0) ?? 0);
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return left.length - right.length;
}
export type MintId = (
  kind: "folder" | "entry" | "unreadable" | "derived",
  rootId: number,
  path: string,
) => string;

export async function planSelection(
  manifest: ReceiptSelection,
  mintId: MintId,
  destinationId: string | null,
): Promise<PlannedNode[]> {
  const marker = readExportMarker(manifest);
  const nodes: PlannedNode[] = [];
  for (const root of [...manifest.roots].sort(
    (a, b) => codePointOrder(a.name, b.name) || a.rootId - b.rootId,
  )) {
    const unreadableRoot =
      root.kind === "folder" &&
      (manifest.unreadable ?? []).some((item) => item.rootId === root.rootId && item.path === "");
    const folders = new Map<string, { id: string | null }>();
    if (root.kind === "file") folders.set("", { id: destinationId });
    if (marker) {
      folders.set("", { id: destinationId });
      for (const area of marker.areas.keys()) folders.set(area, { id: null });
    }
    const makeFolder = (path: string): { id: string | null } => {
      const existing = folders.get(path);
      if (existing) return existing;
      const parentPath = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      const parentId = path === "" ? destinationId : makeFolder(parentPath).id;
      const filename = path === "" ? root.name : (path.split("/").at(-1) ?? "");
      const node: PlannedNode = {
        id: mintId("folder", root.rootId, path),
        ...(marker?.areas.get(path.split("/")[0])
          ? { area: marker.areas.get(path.split("/")[0]) }
          : {}),
        parentId,
        rootId: root.rootId,
        entryId: null,
        path,
        filename,
        name: filename,
        extension: "",
        kind: "folder",
        filetype: "markdown",
        size: 0,
        sha256: "",
        mimeType: "",
        state: "planned",
        reason: null,
      };
      folders.set(path, node);
      nodes.push(node);
      return node;
    };
    if (!unreadableRoot) {
      if (root.kind === "folder") makeFolder("");
      for (const entry of [...manifest.folders, ...manifest.entries].filter(
        (item) => item.rootId === root.rootId,
      )) {
        if (
          ("derivedFrom" in entry && entry.derivedFrom) ||
          importPathDisposition(entry.path) ||
          (marker?.works && entry.path.split("/")[0] === EXPORT_WORKS_FOLDER)
        )
          continue;
        const isFolder = !("entryId" in entry);
        const folder = isFolder
          ? entry.path
          : entry.path.slice(0, Math.max(0, entry.path.lastIndexOf("/")));
        if (folder) makeFolder(folder);
      }
    }
    const areaByEntryId = new Map<string, ImportArea>();
    const rootEntries = manifest.entries.filter((entry) => entry.rootId === root.rootId);
    const primaryEntries = rootEntries
      .filter((entry) => !entry.derivedFrom)
      .sort((a, b) => codePointOrder(a.path, b.path));
    const derivedEntries = rootEntries
      .filter((entry) => Boolean(entry.derivedFrom))
      .sort((a, b) => codePointOrder(a.path, b.path));

    for (const entry of primaryEntries) {
      const filename =
        root.kind === "file" && !entry.path ? root.name : (entry.path.split("/").at(-1) ?? "");
      const skip =
        entry.size > IMPORT_ADMISSION.fileBytes
          ? "too_large"
          : marker?.works && entry.path.split("/")[0] === EXPORT_WORKS_FOLDER
            ? "export_works"
            : importPathDisposition(entry.path || filename);
      if (skip === "omit") continue;
      const typed = entry.facts;
      let parentPath = entry.path.includes("/")
        ? entry.path.slice(0, entry.path.lastIndexOf("/"))
        : "";
      const folderNote = [parentPath, typed.name].filter(Boolean).join("/");
      if ((typed.kind === "note" || typed.kind === "docx") && folders.has(folderNote)) {
        parentPath = folderNote;
      }
      const id = mintId("entry", root.rootId, entry.path);
      const area = marker?.areas.get(entry.path.split("/")[0]);
      if (area) areaByEntryId.set(id, area);
      nodes.push({
        id,
        ...(area ? { area } : {}),
        parentId: makeFolder(skip ? "" : parentPath).id,
        rootId: root.rootId,
        entryId: entry.entryId,
        path: entry.path,
        filename,
        ...typed,
        size: entry.size,
        sha256: entry.sha256,
        aliases: entry.aliases,
        state: skip ? "skipped" : "planned",
        reason: skip,
      });
    }

    for (const folder of (manifest.derivedFolders ?? []).filter((f) => f.rootId === root.rootId)) {
      const parentArea = areaByEntryId.get(folder.derivedFrom);
      nodes.push({
        id: mintId("derived", root.rootId, derivedNodePath(folder.derivedFrom, folder.path)),
        ...(parentArea ? { area: parentArea } : {}),
        parentId: folder.derivedParentId,
        rootId: root.rootId,
        entryId: null,
        path: folder.path,
        filename: folder.derivedName,
        name: folder.derivedName,
        extension: "",
        kind: "folder",
        filetype: "markdown",
        size: 0,
        sha256: "",
        mimeType: "",
        state: "planned",
        reason: null,
        order: folder.derivedOrder,
      });
    }

    for (const entry of derivedEntries) {
      const { derivedFrom } = entry;
      if (!derivedFrom) continue;
      const filename =
        root.kind === "file" && !entry.path ? root.name : (entry.path.split("/").at(-1) ?? "");
      if (entry.derivedRole === "epub_chapter") {
        const parentArea = areaByEntryId.get(derivedFrom);
        nodes.push({
          id: mintId("derived", root.rootId, derivedNodePath(derivedFrom, entry.path)),
          ...(parentArea ? { area: parentArea } : {}),
          parentId: entry.derivedParentId ?? derivedFrom,
          rootId: root.rootId,
          entryId: entry.entryId,
          path: entry.path,
          filename: entry.facts.name,
          ...entry.facts,
          size: entry.size,
          sha256: entry.sha256,
          aliases: entry.aliases,
          state: "planned",
          reason: null,
          ...(entry.derivedOrder !== undefined ? { order: entry.derivedOrder } : {}),
        });
        continue;
      }
      nodes.push({
        id: mintId("derived", root.rootId, derivedNodePath(derivedFrom, entry.path)),
        area: "assets",
        parentId: null,
        rootId: root.rootId,
        entryId: entry.entryId,
        path: entry.path,
        filename,
        ...entry.facts,
        size: entry.size,
        sha256: entry.sha256,
        aliases: entry.aliases,
        state: "planned",
        reason: null,
      });
    }
  }
  for (const [index, unreadable] of (manifest.unreadable ?? []).entries()) {
    const root = manifest.roots.find((root) => root.rootId === unreadable.rootId);
    const filename = unreadable.path.split("/").at(-1) || root?.name || "";
    nodes.push({
      id: mintId("unreadable", unreadable.rootId, unreadable.path),
      parentId: destinationId,
      rootId: unreadable.rootId,
      entryId: -index - 1,
      path: unreadable.path,
      filename,
      name: filename,
      extension: "",
      kind: "note",
      filetype: "markdown",
      size: 0,
      sha256: "",
      mimeType: "",
      state: "skipped",
      reason: "unreadable",
      reasonParams: { readReason: unreadable.reason ?? "unreadable" },
    });
  }
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const depths = new Map<string, number>();
  const depth = (node: PlannedNode): number => {
    const cached = depths.get(node.id);
    if (cached !== undefined) return cached;
    const parent = node.parentId ? nodesById.get(node.parentId) : undefined;
    const value = parent ? depth(parent) + 1 : 0;
    depths.set(node.id, value);
    return value;
  };
  return nodes.sort((a, b) => {
    const depthDiff = depth(a) - depth(b);
    if (depthDiff !== 0) return depthDiff;
    const orderedA = a.order !== undefined;
    const orderedB = b.order !== undefined;
    if (orderedA && orderedB) {
      return (
        codePointOrder(a.parentId ?? "", b.parentId ?? "") ||
        (a.order as number) - (b.order as number) ||
        codePointOrder(a.id, b.id)
      );
    }
    if (orderedA !== orderedB) return orderedA ? 1 : -1;
    return (
      (a.kind === "folder" ? -1 : 1) - (b.kind === "folder" ? -1 : 1) ||
      Number(renderFilename(b.name, b.extension) === b.filename) -
        Number(renderFilename(a.name, a.extension) === a.filename) ||
      codePointOrder(a.filename, b.filename)
    );
  });
}

export async function planWithDerivedIds(
  manifest: ReceiptSelection,
  scope: { projectId: string },
  destinationId: string | null,
): Promise<PlannedNode[]> {
  return planSelection(
    manifest,
    (kind, rootId, path) =>
      importNodeId({ projectId: scope.projectId, importId: manifest.importId, rootId, kind, path }),
    destinationId,
  );
}
