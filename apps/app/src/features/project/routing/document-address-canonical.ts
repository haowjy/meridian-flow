import { parseToolAddress } from "@meridian/contracts/address";
import { type CatalogFileEntry, sourcePathOf } from "@meridian/contracts/protocol";
import { type ProjectAddress, scratchOwnerKey } from "./project-address";

export function canonicalDocumentAddress(
  address: ProjectAddress,
  document: CatalogFileEntry,
):
  | (ProjectAddress & { destination: Extract<ProjectAddress["destination"], { kind: "document" }> })
  | null {
  const uri = parseToolAddress(document.uri);
  if (!uri) return null;
  if (uri.mount.kind === "mount") {
    const destination: ProjectAddress["destination"] = {
      kind: "document",
      scheme: "space",
      mountAlias: uri.mount.alias,
      path: document.path.join("/"),
    };
    return { ...address, destination, owner: undefined };
  }
  const location = sourcePathOf(uri);
  if (!location) return null;
  const destination: ProjectAddress["destination"] = {
    kind: "document",
    scheme: location.scheme,
    path: document.path.join("/"),
  };
  const scope = document.scope;
  const owner =
    scope.kind === "lineage"
      ? scratchOwnerKey({ workId: "", rootThreadId: scope.rootThreadId })
      : scope.kind === "work" && uri.mount.kind === "scratch"
        ? scratchOwnerKey({ workId: scope.workId })
        : undefined;
  return { ...address, destination, owner };
}
