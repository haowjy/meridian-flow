import { hasDisplayableProperties } from "@meridian/contracts";
import type { CatalogFileEntry, CatalogScope, Filetype } from "@meridian/contracts/protocol";
import {
  classifyFiletype,
  type ProjectContextTreeScheme,
  type SourceOwnerHandle,
  sourceAddress,
} from "@meridian/contracts/protocol";
import { decodeWorkHandle, type ResolvedWorkAuthority } from "@meridian/contracts/works";
import { documentAliases } from "../document-metadata.js";

export type CatalogFileRow = {
  id: string;
  contextSourceId: string;
  folderId: string | null;
  name: string;
  segment: string;
  extension: string;
  fileType: string;
  storageUrl: string | null;
  mimeType: string | null;
  metadata: unknown;
  rank: string | null;
  locationVersion?: bigint;
};

export function sourceAuthority(
  scheme: ProjectContextTreeScheme,
  workId: string | null,
  workHandle: string | null,
  ownerThreadRef?: string | null,
  chatOwned = false,
): SourceOwnerHandle {
  if (scheme !== "scratch" && scheme !== "uploads") return { kind: "contextual" };
  if (chatOwned)
    return ownerThreadRef ? { kind: "chat", chatRef: ownerThreadRef } : { kind: "contextual" };
  if (scheme === "scratch" && ownerThreadRef)
    return { kind: "lineage", rootThreadRef: ownerThreadRef };
  if (!workId) throw new Error("Work-scoped catalog row is missing Work id");
  if (workHandle === null) return { workId, workHandle: null } as ResolvedWorkAuthority;
  const decoded = decodeWorkHandle(workHandle);
  if (!decoded) throw new Error("Persisted Work authority is inconsistent");
  return { workId, workHandle: decoded } as ResolvedWorkAuthority;
}

export function mapAuthoritativeFile(input: {
  document: CatalogFileRow;
  scope: CatalogScope;
  scheme: ProjectContextTreeScheme;
  workId: string | null;
  workHandle: string | null;
  parentPath: readonly string[];
  ownerThreadRef?: string | null;
  chatOwned?: boolean;
}): CatalogFileEntry {
  const { document, scope, scheme } = input;
  const filename = document.name;
  const path = [...input.parentPath, document.segment];
  const classification = classifyFiletype(document.fileType);
  const persistedClassification =
    classification.kind === "tracked"
      ? {
          editable: true as const,
          filetype: document.fileType as Filetype,
          schemaType: classification.schemaType,
        }
      : classification.kind === "custom"
        ? {
            editable: false as const,
            disposition: "custom" as const,
            fileType: classification.fileType,
            mimeType: document.mimeType,
            filetype: document.fileType as Filetype,
          }
        : {
            editable: false as const,
            disposition: "binary" as const,
            fileType:
              classification.kind === "binary" ? classification.fileType : ("binary" as const),
            mimeType: document.mimeType,
          };
  return {
    kind: "file",
    ...(document.locationVersion !== undefined
      ? { locationVersion: document.locationVersion.toString() }
      : {}),
    entryId: document.id,
    scope,
    sourceId: document.contextSourceId,
    parentId: document.folderId ?? document.contextSourceId,
    name: filename,
    aliases: documentAliases(document.metadata),
    hasProperties: hasDisplayableProperties(document.metadata),
    path,
    uri: sourceAddress(
      scheme,
      path.join("/"),
      sourceAuthority(
        scheme,
        input.workId,
        input.workHandle,
        input.ownerThreadRef,
        input.chatOwned,
      ),
    ).normalized,
    extension: document.extension,
    ...persistedClassification,
    provisionalName: false,
    rank: document.rank,
  };
}
