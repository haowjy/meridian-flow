import { t } from "@lingui/core/macro";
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
import { followLinkFrom } from "@/core/editor/links";
import { draftTreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { cn } from "@/lib/utils";
import { type NoteReference, type PopoutNote, useOptionalNotePopout } from "./note-popout-context";

/**
 * The notes half of a page's status pill. Always visible on every document: names the last note
 * opened from the page and brings the popout forward on it, or reads "Notes" and opens the popout
 * on its home tab. Hover lists the page's linked notes and any other notes open in the popout.
 */
export function NotesPill({ projectId, pageId }: { projectId: string; pageId: string }) {
  const popout = useOptionalNotePopout();
  const shownVersion = useTreeVersion();
  const page = popout?.pages[pageId] ?? null;
  const version = page?.draftId ? draftTreeVersion(page.draftId) : shownVersion;
  const trees = useProjectTrees(projectId, { version });
  const portalContainer = usePortalContainer();
  const [hoverOpen, setHoverOpen] = useState(false);
  // Clicking the trigger focuses it, which causes Radix HoverCard to re-open unless suppressed
  // until the pointer leaves the trigger.
  const suppressHoverRef = useRef(false);
  if (!popout) return null;

  const nameOf = (documentId: string, fallback?: string) =>
    trees.find(documentId)?.file.name ?? fallback ?? t`Note`;
  const linked = page?.references ?? [];
  const linkedIds = new Set(linked.map((item) => item.documentId));
  const otherOpen = popout.notes.filter((note) => !linkedIds.has(note.documentId));
  const last = popout.lastFromPage[pageId];

  const showingId = popout.mode === "floating" || popout.mode === "window" ? popout.activeId : null;
  const dismissHover = () => {
    suppressHoverRef.current = true;
    setHoverOpen(false);
  };
  const openLinked = (item: NoteReference) => {
    dismissHover();
    if (page && !page.editor.isDestroyed) {
      followLinkFrom(page.editor, { ref: item.ref, href: item.href });
    } else {
      popout.openNote({ documentId: item.documentId, title: item.title, from: pageId });
    }
  };
  const onClick = () => {
    dismissHover();
    if (last) popout.openNote(last);
    else popout.openHome();
  };
  const label = last ? nameOf(last.documentId, last.title) : t`Notes`;
  const pageName = nameOf(pageId, t`this page`);
  const hasHoverItems = linked.length > 0 || otherOpen.length > 0;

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
          className="focus-ring -my-1 -mr-2.5 flex min-w-0 cursor-pointer items-center gap-1 self-stretch rounded-r-full border-l border-border-subtle py-1 pr-2.5 pl-2 transition-colors first:-ml-2.5 first:rounded-l-full first:border-l-0 first:pl-2.5 hover:bg-ink-fill hover:text-foreground"
        >
          <StickyNote className="size-3 shrink-0" aria-hidden />
          <span className="max-w-32 truncate">{label}</span>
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
            {linked.length > 0 ? (
              <>
                <div className={dropdownGroupLabelClass}>{t`Referenced in ${pageName}`}</div>
                {linked.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => openLinked(item)}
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
                      dismissHover();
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
