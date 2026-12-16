import { UNFILED_ROOT } from "@meridian/contracts/address";
import { newId } from "@meridian/project-tree";
import { useCallback } from "react";
import { contextRouteRequest } from "@/client/project-shell/project-route";
import type { ShownMount } from "@/client/project-shell/store";
import { useProjectTreeView } from "@/client/query/useProjectTree";
import { makeFolders } from "@/core/project-tree/tree-actions";
import { useTreeVersion } from "@/core/project-tree/tree-version";
import { armEditorFocus } from "@/features/editor/focus-on-open";
import { useOpenCreatedDocument } from "../review-launch";
import {
  type OpenContextRoute,
  useCaptureProjectNavigation,
} from "../routing/ProjectNavigationContext";
import { useEntryActions } from "./entry-drag/entry-actions";
import type { ProjectMenuFolder } from "./use-project-menu-source";

export type NewDocumentSideMeta = {
  workId?: string;
  rootThreadId?: string;
  mount?: ShownMount;
};

export type NewDocumentOpener =
  | OpenContextRoute
  | { kind: "side"; openInSide: (documentId: string, meta?: NewDocumentSideMeta) => void };

export function useNewDocument(
  projectId: string,
  opener: NewDocumentOpener | null,
): ((folder?: ProjectMenuFolder | null) => void) | undefined {
  const captureNavigation = useCaptureProjectNavigation();
  const actions = useEntryActions(projectId);
  const version = useTreeVersion();
  const openCreated = useOpenCreatedDocument(
    undefined,
    typeof opener === "function" ? { to: "main" } : undefined,
  );
  const { tree } = useProjectTreeView(projectId, "space", { version });
  const create = useCallback(
    async (folder: ProjectMenuFolder | null) => {
      if (!opener) return;
      if (folder && !folder.writable) return;
      let list = actions.project;
      let parentId: string;
      if (folder) {
        list = actions.inList(folder.tree.list);
        parentId = folder.entryId;
      } else {
        if (!tree) return;
        parentId = makeFolders(tree, actions.project, UNFILED_ROOT);
      }
      const scheme = folder?.scheme ?? "space";
      const mountAlias = folder?.mountAlias;
      const owner = folder?.owner ?? {};
      const isCurrent = captureNavigation?.();
      const documentId = newId();
      const made = list.create({
        parentId,
        name: "Untitled",
        node: documentId,
        provisional: true,
        kind: "document",
      });
      const { path } = made;
      if (!path) throw new Error("The new document has no path");
      const document = {
        documentId,
        contextLocation: { scheme, ...(mountAlias ? { mountAlias } : {}), path },
      };
      await openCreated(document, async () => {
        if (typeof opener !== "function") {
          armEditorFocus(documentId);
          opener.openInSide(documentId, {
            ...(scheme === "scratch" && owner.workId ? { workId: owner.workId } : {}),
            ...(scheme === "scratch" && owner.rootThreadId
              ? { rootThreadId: owner.rootThreadId }
              : {}),
            ...(mountAlias
              ? { mount: { alias: mountAlias, path: path.slice(1), title: made.name } }
              : {}),
          });
          return;
        }
        const result = await opener(
          contextRouteRequest({
            scheme,
            path: path.slice(1),
            mountAlias,
            documentId,
            workId: owner.workId,
            rootThreadId: owner.rootThreadId,
          }),
          {
            isCurrent,
            focus: true,
            ...(!folder ? { document: { kind: "new", documentId, name: made.name } } : {}),
          },
        );
        if (result.kind === "failed") throw result.error;
      });
    },
    [actions, opener, openCreated, captureNavigation, tree],
  );
  return opener && tree && version.ended === undefined
    ? (folder?: ProjectMenuFolder | null) =>
        void create(folder ?? null).catch((error: unknown) => reportError(error))
    : undefined;
}
