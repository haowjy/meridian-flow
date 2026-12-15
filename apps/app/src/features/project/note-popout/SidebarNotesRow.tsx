import { t } from "@lingui/core/macro";
import { classifyTreeEntry } from "@meridian/contracts/address";
import { StickyNote } from "lucide-react";
import { HoverCard } from "radix-ui";
import { useRef, useState } from "react";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import {
  dropdownGroupLabelClass,
  dropdownPanelClass,
  dropdownRowVariants,
} from "@/components/ui/dropdown-presentation";
import { ListRow } from "@/components/ui/list-row";
import { usePortalContainer } from "@/components/ui/portal-container";
import { followLinkFrom } from "@/core/editor/links/editor";
import { draftTreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { cn } from "@/lib/utils";
import { useOpenInEditor } from "../context/open-project-document";
import { type DocNoteItem, useResolvedNoteLinks } from "./note-links";
import { type PopoutNote, useOptionalNotePopout } from "./note-popout-context";

/**
 * Space-level Notes launcher row in the left sidebar footer (above Unfiled / Trash).
 * Toggles the floating Notes popout (or brings the detached window forward) and lists
 * notes for the active document plus any open popout notes on hover.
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
  const openInEditor = useOpenInEditor(projectId);
  const portalContainer = usePortalContainer();
  const [hoverOpen, setHoverOpen] = useState(false);
  const suppressHoverRef = useRef(false);
  if (!popout) return null;

  const nameOf = (documentId: string, fallback?: string) =>
    trees.find(documentId)?.file.name ?? fallback ?? t`Note`;
  const pagePlace = visibleDocumentId ? trees.find(visibleDocumentId) : null;
  const isNormalPage =
    visibleDocumentId !== null &&
    (!pagePlace || classifyTreeEntry(pagePlace.file.path) === "normal");
  const forDoc = visibleDocumentId && isNormalPage ? noteLinks.notesFor(visibleDocumentId) : [];
  const forDocIds = new Set(forDoc.map((item) => item.documentId));
  const otherOpen = popout.notes.filter((note) => !forDocIds.has(note.documentId));

  const isOpen = popout.mode === "floating" || popout.mode === "window";
  const showingId = isOpen ? popout.activeId : null;
  const closeHover = () => setHoverOpen(false);

  const openDocNote = (item: DocNoteItem) => {
    closeHover();
    if (item.reference && page && !page.editor.isDestroyed) {
      followLinkFrom(page.editor, { ref: item.reference.ref, href: item.reference.href });
      return;
    }
    void openInEditor({
      documentId: item.documentId,
      title: item.title,
      ...(visibleDocumentId ? { fromDocumentId: visibleDocumentId } : {}),
      ...(draftId ? { draftId } : {}),
    });
  };

  const onOpen = () => {
    suppressHoverRef.current = true;
    closeHover();
    if (popout.mode === "floating") {
      popout.setMode("minimized");
    } else if (popout.mode === "minimized" || popout.mode === "window") {
      popout.show();
    } else {
      popout.openHome();
    }
  };

  const count = forDoc.length;
  const pageName = visibleDocumentId ? nameOf(visibleDocumentId, t`this page`) : t`this page`;
  const hasHoverItems = forDoc.length > 0 || otherOpen.length > 0;

  return (
    <div
      className="shrink-0 border-t border-border-subtle px-2 py-1"
      onPointerLeave={() => {
        suppressHoverRef.current = false;
      }}
    >
      <HoverCard.Root
        open={hoverOpen}
        onOpenChange={(next) => {
          if (next && suppressHoverRef.current) return;
          setHoverOpen(next);
        }}
        openDelay={300}
        closeDelay={150}
      >
        <HoverCard.Trigger asChild>
          <div>
            <ListRow
              icon={StickyNote}
              title={t`Notes`}
              meta={count > 0 ? count : undefined}
              selected={isOpen}
              controlProps={{ "aria-expanded": isOpen }}
              onOpen={onOpen}
            />
          </div>
        </HoverCard.Trigger>
        {hasHoverItems ? (
          <HoverCard.Portal container={portalContainer}>
            <HoverCard.Content
              side="right"
              align="end"
              sideOffset={8}
              className={cn(dropdownPanelClass, "z-50 w-60 p-1.5")}
            >
              {forDoc.length > 0 ? (
                <>
                  <div className={dropdownGroupLabelClass}>{t`For ${pageName}`}</div>
                  {forDoc.map((item) => (
                    <button
                      key={item.documentId}
                      type="button"
                      onClick={() => openDocNote(item)}
                      className={dropdownRowVariants({ selected: item.documentId === showingId })}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {nameOf(item.documentId, item.title)}
                      </span>
                    </button>
                  ))}
                </>
              ) : null}
              {otherOpen.length > 0 ? (
                <>
                  <div className={dropdownGroupLabelClass}>{t`Open notes`}</div>
                  {otherOpen.map((note: PopoutNote) => (
                    <button
                      key={note.documentId}
                      type="button"
                      onClick={() => {
                        closeHover();
                        popout.openNote(note);
                      }}
                      className={dropdownRowVariants({ selected: note.documentId === showingId })}
                    >
                      <span className="min-w-0 flex-1 truncate">
                        {nameOf(note.documentId, note.title)}
                      </span>
                    </button>
                  ))}
                </>
              ) : null}
            </HoverCard.Content>
          </HoverCard.Portal>
        ) : null}
      </HoverCard.Root>
    </div>
  );
}
