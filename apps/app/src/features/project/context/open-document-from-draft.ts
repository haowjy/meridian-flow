import {
  classifyFiletype,
  type Filetype,
  fileKindOf,
  readSegment,
} from "@meridian/contracts/protocol";
import type { OpenDocument } from "@/client/stores";
import type { TreeLocation } from "@/lib/tree-address";

export function openDocumentFromDraftGroup(group: {
  documentId: string;
  contextLocation?: TreeLocation | null;
  documentName?: string | null;
  filetype?: Filetype;
}): Extract<OpenDocument, { kind: "tracked" }> | null {
  const location = group.contextLocation;
  if (!location?.path) return null;
  const { scheme, path } = location;
  const cleanPath = path.replace(/^\/+/, "");
  const guessed = fileKindOf({
    address: location.mountAlias
      ? { mount: { kind: "mount", alias: location.mountAlias }, path: cleanPath }
      : { mount: { kind: "space" }, path: cleanPath },
    arrival: "typed",
  });
  const filetype: Filetype = group.filetype ?? (guessed.ok ? guessed.value.filetype : "markdown");
  const classification = classifyFiletype(filetype);
  if (classification.kind !== "tracked") return null;
  const basename = readSegment(path.slice(path.lastIndexOf("/") + 1)).name;
  return {
    kind: "tracked",
    documentId: group.documentId,
    scheme,
    ...(location.mountAlias ? { mountAlias: location.mountAlias } : {}),
    path,
    name: basename || (group.documentName ?? group.documentId),
    editable: true,
    filetype,
    schemaType: classification.schemaType,
  };
}
