import { UNFILED_ROOT } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { type OpenDocument, type OpenDocumentOwner, replaceOwner } from "@/client/stores";
import { parentPath as parentFolderPath } from "./file-suggestions";

export type TabLocation = {
  scheme: ProjectContextTreeScheme;
  parentPath: string;
  folders: string[];
  leaf: string;
  provisional: boolean;
  editable: boolean;
  path: string | null;
} & OpenDocumentOwner;

export type IdentityDestination = {
  parentId?: string;
  scheme: ProjectContextTreeScheme;
  folderPath: string;
} & OpenDocumentOwner;

export type DesiredIdentity = {
  destination: IdentityDestination;
  name: string;
};

export function identityDestination(
  location: TabLocation,
  editorWorkId: string | null,
  choice?: Pick<IdentityDestination, "scheme" | "folderPath" | "parentId">,
): IdentityDestination {
  const scheme = choice?.scheme ?? location.scheme;
  const folderPath = choice?.folderPath ?? location.parentPath;
  if (scheme === location.scheme && location.rootThreadId !== undefined)
    return {
      scheme,
      folderPath,
      ...(choice?.parentId ? { parentId: choice.parentId } : {}),
      ...replaceOwner(location),
    };
  const workId =
    scheme === "scratch"
      ? ((scheme === location.scheme ? location.workId : undefined) ?? editorWorkId ?? undefined)
      : undefined;
  return {
    scheme,
    folderPath,
    ...(choice?.parentId ? { parentId: choice.parentId } : {}),
    ...replaceOwner({ workId }),
  };
}

export function tabLocation(tab: OpenDocument): TabLocation {
  if (tab.kind === "new") {
    return {
      scheme: "space",
      parentPath: `/${UNFILED_ROOT}`,
      folders: [".meridian", "unfiled"],
      leaf: tab.name,
      provisional: true,
      editable: true,
      path: null,
    };
  }
  const segments = tab.path.split("/").filter(Boolean);
  return {
    scheme: tab.scheme,
    parentPath: parentFolderPath(tab.path),
    folders: segments.slice(0, -1),
    leaf: tab.name,
    provisional:
      (tab.scheme === "space" && tab.path.replace(/^\/+/, "").startsWith(`${UNFILED_ROOT}/`)) ||
      (tab.kind === "tracked" && Boolean(tab.provisionalName)),
    editable: tab.kind === "tracked",
    path: tab.path,
    ...replaceOwner(tab),
  };
}
