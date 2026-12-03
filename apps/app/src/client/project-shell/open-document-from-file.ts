import { parseToolAddress } from "@meridian/contracts/address";
import type {
  CatalogFileEntry,
  ContextOwner,
  ProjectContextTreeScheme,
} from "@meridian/contracts/protocol";
import type { OpenDocument, OpenDocumentOwner, ServerOpenDocument } from "@/client/stores";
import type { TreeFile } from "@/core/project-tree/tree-view";

function chatRefOf(file: TreeFile): string | undefined {
  const mount = parseToolAddress(file.uri)?.mount;
  if (mount?.kind !== "uploads") throw new Error("A chat's upload must have an uploads mount");
  return mount.chatRef;
}

function lineageRefOf(file: TreeFile): string {
  const mount = parseToolAddress(file.uri)?.mount;
  if (mount?.kind !== "scratch" || mount.owner?.kind !== "chat")
    throw new Error("A chat's Scratch file must name its chat");
  return mount.owner.chatRef;
}

export function openDocumentFromFile(
  scheme: ProjectContextTreeScheme,
  file: TreeFile,
  owner: ContextOwner = {},
): ServerOpenDocument {
  if (scheme === "uploads" && !owner.chatThreadId)
    throw new Error("A chat's upload tab requires its chat");
  if (scheme === "scratch" && !owner.workId && !owner.rootThreadId)
    throw new Error("Scratch tabs require a Work row id or a lineage");
  const tabOwner: OpenDocumentOwner =
    scheme === "uploads" && owner.chatThreadId
      ? { chatThreadId: owner.chatThreadId, chatRef: chatRefOf(file) }
      : scheme === "scratch" && owner.rootThreadId
        ? { rootThreadId: owner.rootThreadId, rootThreadRef: lineageRefOf(file) }
        : scheme === "scratch" && owner.workId
          ? { workId: owner.workId }
          : {};
  const mount = parseToolAddress(file.uri)?.mount;
  const mountAlias = mount?.kind === "mount" ? mount.alias : undefined;
  const base = {
    documentId: file.documentId,
    scheme,
    ...(mountAlias ? { mountAlias } : {}),
    path: file.path,
    name: file.name,
    provisionalName: file.provisionalName,
    ...tabOwner,
  };
  return {
    ...base,
    ...(file.editable
      ? {
          kind: "tracked" as const,
          editable: true as const,
          filetype: file.filetype,
          schemaType: file.schemaType,
        }
      : {
          kind: "viewer" as const,
          editable: false as const,
          fileType: file.fileType,
          mimeType: file.mimeType,
        }),
  };
}

export function treeFileFromCatalogEntry(entry: CatalogFileEntry): TreeFile {
  const base = {
    kind: "file" as const,
    entryId: entry.entryId,
    parentId: entry.parentId,
    documentId: entry.entryId,
    name: entry.name,
    extension: entry.extension,
    aliases: entry.aliases,
    path: `/${entry.path.join("/")}`,
    uri: entry.uri,
    provisionalName: entry.provisionalName,
    hasProperties: entry.hasProperties ?? false,
  };
  if (entry.editable)
    return { ...base, editable: true, filetype: entry.filetype, schemaType: entry.schemaType };
  return {
    ...base,
    editable: false,
    disposition: entry.disposition,
    fileType: entry.fileType,
    ...(entry.disposition === "custom" ? { filetype: entry.filetype } : {}),
    ...(entry.mimeType ? { mimeType: entry.mimeType } : {}),
  };
}

export const serverDocumentFromFile = openDocumentFromFile;

export type TabPlacement =
  | { kind: "none" }
  | { kind: "removed" }
  | { kind: "projected"; document: OpenDocument };

export function placeTab(
  found: { scheme: ProjectContextTreeScheme; file: TreeFile; owner: ContextOwner } | null,
  listSynced: boolean,
): TabPlacement {
  if (!found) return listSynced ? { kind: "removed" } : { kind: "none" };
  return {
    kind: "projected",
    document: openDocumentFromFile(found.scheme, found.file, found.owner),
  };
}
