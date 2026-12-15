import { t } from "@lingui/core/macro";
import { classifyTreeEntry } from "@meridian/contracts/address";
import { StickyNote } from "lucide-react";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { ListRow } from "@/components/ui/list-row";
import { draftTreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { useResolvedNoteLinks } from "./note-links";
import { useOptionalNotePopout } from "./note-popout-context";

/**
 * Space-level Notes launcher row in the left sidebar footer (above Unfiled / Trash).
 * Toggles the floating Notes popout (or brings the detached window forward).
 */
export function SidebarNotesRow({ projectId }: { projectId: string }) {
  const popout = useOptionalNotePopout();
  const visibleDocumentId = popout?.visibleDocumentId ?? null;
  const shownVersion = useTreeVersion();
  const page = visibleDocumentId ? (popout?.pages[visibleDocumentId] ?? null) : null;
  const version = page?.draftId ? draftTreeVersion(page.draftId) : shownVersion;
  const draftId = version.view.draft ?? null;
  const trees = useProjectTrees(projectId, { version });
  const spaceSource = trees.sources.find((source) => source.scheme === "space");
  const spaceTree = spaceSource ? trees.tree(spaceSource.id) : null;
  const noteLinks = useResolvedNoteLinks(projectId, draftId, spaceTree);
  if (!popout) return null;

  const pagePlace = visibleDocumentId ? trees.find(visibleDocumentId) : null;
  const isNormalPage =
    visibleDocumentId !== null &&
    (!pagePlace || classifyTreeEntry(pagePlace.file.path) === "normal");
  const count =
    visibleDocumentId && isNormalPage ? noteLinks.notesFor(visibleDocumentId).length : 0;

  const isOpen = popout.mode === "floating" || popout.mode === "window";

  const onOpen = () => {
    if (popout.mode === "floating") {
      popout.setMode("minimized");
    } else if (popout.mode === "minimized" || popout.mode === "window") {
      popout.show();
    } else {
      popout.openHome();
    }
  };

  return (
    <div className="shrink-0 border-t border-border-subtle px-2 py-1">
      <ListRow
        icon={StickyNote}
        title={t`Notepad`}
        meta={count > 0 ? count : undefined}
        selected={isOpen}
        controlProps={{ "aria-expanded": isOpen }}
        onOpen={onOpen}
      />
    </div>
  );
}
