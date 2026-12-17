import { useCallback } from "react";
import {
  useAccountId,
  useDraftCommandOwner,
  useOptionalContextRemovalCoordinator,
} from "@/client/account/account-context";
import { useSidebarSection } from "@/client/project-shell/store";
import type { TreeDeletion } from "@/core/project-tree/tree-undo";
import type { TreeVersion } from "@/core/project-tree/tree-version";
import { useShellTreeVersion } from "../tree-version";
import type { DragEntry } from "./entry-drag/entry";
import { useEntryActions } from "./entry-drag/entry-actions";
import { runDelete } from "./entry-drag/entry-failure";

export function useDeleteContextEntries(
  projectId: string,
  at: "sidebar" | "tree" | "main" = "tree",
  version?: TreeVersion,
  targetProjectId: string = projectId,
) {
  const accountId = useAccountId();
  const section = useSidebarSection(accountId, projectId);
  const surface = at === "sidebar" ? section : at;
  const listed = useEntryActions(targetProjectId, version);
  const shell = useShellTreeVersion();
  const drafted = useEntryActions(targetProjectId, shell?.draftVersion ?? version);
  const removal = useOptionalContextRemovalCoordinator();
  const { notices } = useDraftCommandOwner();
  return useCallback(
    (entries: readonly DragEntry[], onDeleted?: (deletion: TreeDeletion) => void) =>
      runDelete(
        { projectId, removal, notice: surface ? { notices, at: surface } : null },
        entries.map(({ ref, name, view }) => ({
          kind: ref.kind,
          id: ref.id,
          name,
          actions:
            view.kind === "draft" && shell?.draftVersion && view.draft === shell.draftId
              ? drafted
              : listed,
        })),
        onDeleted,
      ),
    [removal, projectId, listed, drafted, shell, notices, surface],
  );
}
