import { newId } from "@meridian/project-tree";
import { useCallback } from "react";
import { useProjectContextSources } from "@/client/query/useContextSources";
import { sourceFor } from "@/client/query/useProjectTree";
import { useTreeActions } from "@/client/query/useTreeActions";
import { useTreeVersion } from "@/core/project-tree/tree-version";
import { armEditorFocus } from "@/features/editor/focus-on-open";
import { useOpenCreatedDocument } from "../review-launch";
import {
  type OpenContextRoute,
  useCaptureProjectNavigation,
} from "../routing/ProjectNavigationContext";

export type NewDocumentOpener =
  | OpenContextRoute
  | { kind: "side"; openInSide: (documentId: string) => void };

export function useNewDocument(
  projectId: string,
  opener: NewDocumentOpener | null,
): (() => void) | undefined {
  const captureNavigation = useCaptureProjectNavigation();
  const actions = useTreeActions({ kind: "project", projectId });
  const version = useTreeVersion();
  const openCreated = useOpenCreatedDocument();
  const unfiled = useProjectContextSources(projectId);
  const unfiledId = unfiled ? sourceFor(unfiled, "unfiled", {})?.id : undefined;
  const create = useCallback(async () => {
    if (!opener || !unfiledId) return;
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
      contextLocation: { scheme: "unfiled" as const, path },
    };
    await openCreated(document, async () => {
      if (typeof opener !== "function") {
        armEditorFocus(documentId);
        opener.openInSide(documentId);
        return;
      }
      const result = await opener(
        { scheme: "unfiled", path: path.slice(1), documentId },
        {
          isCurrent,
          focus: true,
          document: { kind: "new", documentId, name: made.name },
        },
      );
      if (result.kind === "failed") throw result.error;
    });
  }, [actions, opener, openCreated, captureNavigation, unfiledId, version]);
  return opener && unfiledId && version.ended === undefined
    ? () => void create().catch((error: unknown) => reportError(error))
    : undefined;
}
