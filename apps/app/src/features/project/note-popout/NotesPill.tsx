import { t } from "@lingui/core/macro";
import type { Editor } from "@tiptap/core";
import { StickyNote } from "lucide-react";
import { HoverCard } from "radix-ui";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import {
  dropdownGroupLabelClass,
  dropdownPanelClass,
  dropdownRowVariants,
} from "@/components/ui/dropdown-presentation";
import { usePortalContainer } from "@/components/ui/portal-container";
import { followLinkFrom } from "@/core/editor/links";
import type { ChapterReferenceItem } from "@/features/editor/references/useChapterReferences";
import { cn } from "@/lib/utils";
import { type PopoutNote, useNotePillHost, useOptionalNotePopout } from "./note-popout-context";

type PageNotes = {
  pageId: string;
  editor: Editor;
  /** The page's links to notes, from its References. */
  references: readonly ChapterReferenceItem[];
};

/** The notes half of a page's status pill, while that page is on screen. */
export function NotesPill({
  projectId,
  page,
  active,
}: {
  projectId: string;
  page: PageNotes;
  active: boolean;
}) {
  useNotePillHost(active);
  return active ? <NotesPillButton projectId={projectId} page={page} /> : null;
}

/**
 * Names the last note opened from the page and brings the popout forward on it; otherwise "Notes"
 * opens the page's first linked note, or brings back what the popout holds. Hover lists the
 * page's linked notes and the notes open in the popout.
 */
export function NotesPillButton({
  projectId,
  page,
}: {
  projectId: string;
  page: PageNotes | null;
}) {
  const popout = useOptionalNotePopout();
  const trees = useProjectTrees(projectId);
  const portalContainer = usePortalContainer();
  if (!popout) return null;

  const nameOf = (documentId: string, fallback?: string) =>
    trees.find(documentId)?.file.name ?? fallback ?? t`Note`;
  const linked = page?.references ?? [];
  const linkedIds = new Set(linked.map((item) => item.documentId));
  const otherOpen = popout.notes.filter((note) => !linkedIds.has(note.documentId));
  const last = page ? popout.lastFromPage[page.pageId] : undefined;
  if (!last && linked.length === 0 && popout.notes.length === 0) return null;

  const showingId = popout.minimized ? null : popout.activeId;
  const openLinked = (item: ChapterReferenceItem) => {
    if (page) followLinkFrom(page.editor, { ref: item.ref, href: item.href });
  };
  const first = linked[0];
  const onClick = () => {
    if (last) popout.openNote(last);
    else if (first && popout.notes.length === 0) openLinked(first);
    else popout.show();
  };
  const label = last ? nameOf(last.documentId, last.title) : t`Notes`;
  const pageName = page ? nameOf(page.pageId, t`this page`) : "";

  return (
    <HoverCard.Root openDelay={300} closeDelay={150}>
      <HoverCard.Trigger asChild>
        <button
          type="button"
          onClick={onClick}
          aria-label={last ? t`Show note ${label}` : t`Show notes`}
          className="focus-ring -my-1 -mr-2.5 flex min-w-0 cursor-pointer items-center gap-1 self-stretch rounded-r-full border-l border-border-subtle py-1 pr-2.5 pl-2 transition-colors first:-ml-2.5 first:rounded-l-full first:border-l-0 first:pl-2.5 hover:bg-ink-fill hover:text-foreground"
        >
          <StickyNote className="size-3 shrink-0" aria-hidden />
          <span className="max-w-32 truncate">{label}</span>
        </button>
      </HoverCard.Trigger>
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
                    {item.documentId ? nameOf(item.documentId, item.title) : item.title}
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
                  onClick={() => popout.openNote(note)}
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
    </HoverCard.Root>
  );
}
