import { makeAddress, parseToolAddress } from "@meridian/contracts/address";
import {
  type CatalogFileEntry,
  type ChatUploadsResult,
  type ContextOwner,
  classifyFiletype,
  type DocumentFileType,
  documentFileTypeFor,
  entryExtension,
  type Filetype,
  fileKindOf,
  filetypeForKnownPath,
  type ProjectContextTreeScheme,
  readSegment,
  splitExtension,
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
    path: `/${entry.path.join("/")}`,
    uri: entry.uri,
    provisionalName: entry.provisionalName,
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

export function treeFileFromChatUpload(
  row: ChatUploadsResult["uploads"][number],
  parentId: string,
): TreeFile | null {
  const address = parseToolAddress(row.uri);
  if (!address) return null;
  const { suffix, name } = readSegment(address.path);
  const type = classifyFiletype(row.fileType);
  const base = {
    kind: "file" as const,
    entryId: row.documentId,
    documentId: row.documentId,
    parentId,
    name,
    suffix,
    extension:
      type.kind === "tracked" && type.schemaType === "document"
        ? ""
        : splitExtension(name).extension,
    path: address.path,
    uri: row.uri,
    provisionalName: false,
  };
  return type.kind === "tracked"
    ? { ...base, editable: true, filetype: row.fileType, schemaType: type.schemaType }
    : {
        ...base,
        editable: false,
        disposition: type.kind === "custom" ? "custom" : "binary",
        fileType: type.kind === "unknown" ? "binary" : type.fileType,
      };
}

export function treeFileFromMountedLink(input: {
  documentId: string;
  mountAlias: string;
  path: string;
  title?: string;
  filetype?: Filetype;
  file?: { fileType: string; mimeType: string | null };
}): TreeFile {
  const cleanPath = input.path.replace(/^\/+/, "");
  const fullPath = `/${cleanPath}`;
  const basename = readSegment(cleanPath.slice(cleanPath.lastIndexOf("/") + 1)).name;
  const name = basename || input.title || input.documentId;
  const uri = makeAddress({ kind: "mount", alias: input.mountAlias }, cleanPath).normalized;
  const base = {
    kind: "file" as const,
    entryId: input.documentId,
    parentId: "",
    documentId: input.documentId,
    name,
    extension: entryExtension({
      kind: input.file ? "file" : "document",
      name,
      filetype: input.filetype,
    }),
    path: fullPath,
    uri,
    provisionalName: false,
  };
  if (input.file) {
    const filetype = input.filetype ?? filetypeForKnownPath(fullPath);
    const fileType = resolvedDocumentFileType(input.file.fileType, filetype, input.file.mimeType);
    return {
      ...base,
      editable: false,
      disposition: filetype === "notebook" ? "custom" : "binary",
      fileType,
      ...(filetype === "notebook" ? { filetype } : {}),
      ...(input.file.mimeType ? { mimeType: input.file.mimeType } : {}),
    };
  }
  const guessed = fileKindOf({
    address: { mount: { kind: "mount", alias: input.mountAlias }, path: cleanPath },
    arrival: "typed",
  });
  const filetype: Filetype = input.filetype ?? (guessed.ok ? guessed.value.filetype : "markdown");
  const classification = classifyFiletype(filetype);
  if (classification.kind === "tracked") {
    return { ...base, editable: true, filetype, schemaType: classification.schemaType };
  }
  return {
    ...base,
    editable: false,
    disposition: classification.kind === "custom" ? "custom" : "binary",
    fileType: classification.kind === "unknown" ? "binary" : classification.fileType,
    ...(classification.kind === "custom" ? { filetype } : {}),
  };
}

function resolvedDocumentFileType(
  raw: string,
  filetype: ReturnType<typeof filetypeForKnownPath>,
  mimeType: string | null,
): DocumentFileType {
  if (raw === "pdf" || raw === "image" || raw === "docx" || raw === "binary") return raw;
  return documentFileTypeFor({ filetype, mimeType: mimeType ?? "" }) ?? "binary";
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
