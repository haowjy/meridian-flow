import { newId } from "@meridian/project-tree";
import { useCallback } from "react";
import { useProjectTreeView } from "@/client/query/useProjectTree";
import { useTreeActions } from "@/client/query/useTreeActions";
import { makeFolders } from "@/core/project-tree/tree-actions";
import { useTreeVersion } from "@/core/project-tree/tree-version";
import { useOpenCreatedDocument } from "../review-launch";
import {
  type OpenContextRoute,
  useCaptureProjectNavigation,
} from "../routing/ProjectNavigationContext";

export function useNewDocument(
  projectId: string,
  open: OpenContextRoute | null,
): (() => void) | undefined {
  const captureNavigation = useCaptureProjectNavigation();
  const actions = useTreeActions({ kind: "project", projectId });
  const version = useTreeVersion();
  const openCreated = useOpenCreatedDocument();
  const { tree } = useProjectTreeView(projectId, "space", { version });
  const create = useCallback(async () => {
    if (!open || !tree) return;
    const unfiledId = makeFolders(tree, actions, ".meridian/unfiled");
    const isCurrent = captureNavigation?.();
    const documentId = newId();
    const made = actions.create({
      parentId: unfiledId,
      name: "Untitled",
      node: documentId,
      provisional: true,
      kind: "document",
    });
    const { path } = made;
    if (!path) throw new Error("The new document is not in Unfiled");
    const document = {
      documentId,
      contextLocation: { scheme: "space" as const, path },
    };
    await openCreated(document, async () => {
      const result = await open(
        { scheme: "space", path: path.slice(1), documentId },
        {
          isCurrent,
          focus: true,
          document: { kind: "new", documentId, name: made.name },
        },
      );
      if (result.kind === "failed") throw result.error;
    });
  }, [actions, open, openCreated, captureNavigation, tree]);
  return open && tree && version.ended === undefined
    ? () => void create().catch((error: unknown) => reportError(error))
    : undefined;
}
