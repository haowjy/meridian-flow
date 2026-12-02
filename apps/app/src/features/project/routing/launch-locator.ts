import {
  type ContextRouteRequest,
  contextRouteRequest,
} from "@/client/project-shell/project-route";
import type { OpenDocument } from "@/client/stores";
import type { TreeView } from "@/core/project-tree/tree-view";
import { treeRouteLocation } from "@/lib/tree-address";
import { routeTargetForTab } from "../context/open-document-identity";
import { canonicalDocumentPath } from "./local-document-address";
import type { ProjectDestination } from "./project-address";

export function resolveLaunchLocator(input: {
  requested: ContextRouteRequest;
  tabs: readonly OpenDocument[];
  addressed: ProjectDestination;
  addressNamesIt: boolean;
  draftOnly: boolean;
  tree: Pick<TreeView, "findDocument"> | null;
  selected: boolean;
}): ContextRouteRequest {
  const { requested } = input;
  const { documentId } = requested;
  if (!documentId) return requested;
  const tab = input.tabs.find(
    (candidate) => candidate.kind !== "new" && candidate.documentId === documentId,
  );
  if (tab && tab.kind !== "new") return { ...routeTargetForTab(tab), documentId };
  if (input.addressNamesIt && input.addressed.kind === "document") {
    return contextRouteRequest({
      ...requested,
      scheme: input.addressed.scheme,
      mountAlias: input.addressed.mountAlias,
      path: `/${canonicalDocumentPath(input.addressed.path)}`,
    });
  }
  if (input.draftOnly) return requested;
  const locate = (uri: string) => {
    const parsed = treeRouteLocation(uri);
    return parsed
      ? { scheme: parsed.scheme, mountAlias: parsed.mountAlias, path: parsed.path }
      : null;
  };
  const live = input.tree?.findDocument(documentId);
  const cached = live ? locate(live.uri) : null;
  if (cached) return contextRouteRequest({ ...requested, ...cached });
  if (input.selected) return requested;
  throw new Error("The reviewed document could not be located");
}
