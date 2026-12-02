import { sourceAddress } from "@meridian/contracts/protocol";
import {
  type ContextRouteRequest,
  contextRouteRequest,
} from "@/client/project-shell/project-route";
import type { OpenDocument } from "@/client/stores";

export function routeTargetForTab(tab: OpenDocument): ContextRouteRequest {
  if (tab.kind === "new") return { scheme: "unfiled", path: "", documentId: tab.documentId };
  if (sourceAddress(tab.scheme, "").mount.kind === "scratch" && !tab.rootThreadId && !tab.workId)
    throw new Error("Work-scoped tab has no Work owner");
  return contextRouteRequest(tab);
}
