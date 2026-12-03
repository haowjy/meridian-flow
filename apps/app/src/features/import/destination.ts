import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { schemeLabel } from "@/features/project/context/context-schemes";

export function isImportScheme(scheme: ProjectContextTreeScheme): scheme is "space" {
  return scheme === "space";
}

export type ImportDestination = {
  scheme: "space";
  path: string;
  uri: string;
  name: string;
  folderId: string | null;
};

export function destinationOf(
  scheme: ProjectContextTreeScheme,
  folder: { entryId: string; path: string; uri: string; name: string } | null,
): ImportDestination | null {
  if (!isImportScheme(scheme)) return null;
  return folder
    ? { scheme, path: folder.path, uri: folder.uri, name: folder.name, folderId: folder.entryId }
    : {
        scheme,
        path: "/",
        uri: ".",
        name: schemeLabel(scheme),
        folderId: null,
      };
}
