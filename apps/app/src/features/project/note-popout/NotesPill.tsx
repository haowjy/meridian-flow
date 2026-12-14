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
import { usePortalContainer } from "@/components/ui/portal-container";
import { followLinkFrom } from "@/core/editor/links/editor";
import { draftTreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { cn } from "@/lib/utils";
import { useOpenInEditor } from "../context/open-project-document";
import { type DocNoteItem, useResolvedNoteLinks } from "./note-links";
import { type PopoutNote, useOptionalNotePopout } from "./note-popout-context";

/**
 * The notes half of a page's status pill. Always visible on every document: names the last note
 * opened from the page and brings the popout forward on it, or reads "Notes" and opens the popout
 * on its home tab. Shows the quiet count of notes for the page when > 0. Hover lists all notes
 * for the page (both prose-linked and chapter-linked) plus any other notes open in the popout.
 */
export function NotesPill({ projectId, pageId }: { projectId: string; pageId: string }) {
  const popout = useOptionalNotePopout();
  const shownVersion = useTreeVersion();
  const page = popout?.pages[pageId] ?? null;
  const version = page?.draftId ? draftTreeVersion(page.draftId) : shownVersion;
  const draftId = version.view.draft ?? null;
  const trees = useProjectTrees(projectId, { version });
  const spaceSource = trees.sources.find((source) => source.scheme === "space");
  const spaceTree = spaceSource ? trees.tree(spaceSource.id) : null;
  const noteLinks = useResolvedNoteLinks(projectId, draftId, spaceTree);
  const openInEditor = useOpenInEditor(projectId);
  const portalContainer = usePortalContainer();
  const [hoverOpen, setHoverOpen] = useState(false);
  // Clicking the trigger focuses it, which causes Radix HoverCard to re-open unless suppressed
  // until the pointer leaves the trigger.
  const suppressHoverRef = useRef(false);
  if (!popout) return null;

  const nameOf = (documentId: string, fallback?: string) =>
    trees.find(documentId)?.file.name ?? fallback ?? t`Note`;
  const pagePlace = trees.find(pageId);
  const isNormalPage = !pagePlace || classifyTreeEntry(pagePlace.file.path) === "normal";
  const forDoc = isNormalPage ? noteLinks.notesFor(pageId) : [];
  const forDocIds = new Set(forDoc.map((item) => item.documentId));
  const otherOpen = popout.notes.filter((note) => !forDocIds.has(note.documentId));
  const last = popout.lastFromPage[pageId];

  const showingId = popout.mode === "floating" || popout.mode === "window" ? popout.activeId : null;
  const closeHover = () => {
    setHoverOpen(false);
  };
  const openDocNote = (item: DocNoteItem) => {
    closeHover();
    if (item.reference && page && !page.editor.isDestroyed) {
      followLinkFrom(page.editor, { ref: item.reference.ref, href: item.reference.href });
      return;
    }
    void openInEditor({
      documentId: item.documentId,
      title: item.title,
      fromDocumentId: pageId,
      ...(draftId ? { draftId } : {}),
    });
  };
  const onClick = () => {
    suppressHoverRef.current = true;
    closeHover();
    if (last) popout.openNote(last);
    else popout.openHome();
  };
  const label = last ? nameOf(last.documentId, last.title) : t`Notes`;
  const pageName = nameOf(pageId, t`this page`);
  const hasHoverItems = forDoc.length > 0 || otherOpen.length > 0;

  return (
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
        <button
          type="button"
          onClick={onClick}
          onPointerLeave={() => {
            suppressHoverRef.current = false;
          }}
          aria-label={last ? t`Show note ${label}` : t`Open notes`}
          className="focus-ring -my-1 -mr-2.5 flex min-w-0 cursor-pointer items-center gap-1.5 self-stretch rounded-r-full border-l border-border-subtle py-1 pr-2.5 pl-2 transition-colors first:-ml-2.5 first:rounded-l-full first:border-l-0 first:pl-2.5 hover:bg-ink-fill hover:text-foreground"
        >
          <StickyNote className="size-3 shrink-0" aria-hidden />
          <span className="max-w-32 truncate">{label}</span>
          {forDoc.length > 0 ? (
            <span data-notes-pill-count className="shrink-0 tabular-nums text-muted-foreground">
              {forDoc.length}
            </span>
          ) : null}
        </button>
      </HoverCard.Trigger>
      {hasHoverItems ? (
        <HoverCard.Portal container={portalContainer}>
          <HoverCard.Content
            side="top"
            align="end"
            sideOffset={6}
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
  );
}
