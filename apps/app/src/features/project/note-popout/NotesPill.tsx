import { t } from "@lingui/core/macro";
import { StickyNote } from "lucide-react";
import { HoverCard } from "radix-ui";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { dropdownPanelClass, dropdownRowVariants } from "@/components/ui/dropdown-presentation";
import { usePortalContainer } from "@/components/ui/portal-container";
import { cn } from "@/lib/utils";
import { type PopoutNote, useNotePillHost, useOptionalNotePopout } from "./note-popout-context";

/** The notes half of a page's status pill, while that page is on screen. */
export function NotesPill({
  projectId,
  pageId,
  active,
}: {
  projectId: string;
  pageId: string;
  active: boolean;
}) {
  useNotePillHost(active);
  return active ? <NotesPillButton projectId={projectId} pageId={pageId} /> : null;
}

/**
 * Names the last note opened from `pageId` and brings the popout forward on it; with none, "Notes"
 * brings back whatever the popout holds. Hover lists the open notes.
 */
export function NotesPillButton({
  projectId,
  pageId,
}: {
  projectId: string;
  pageId: string | null;
}) {
  const popout = useOptionalNotePopout();
  const trees = useProjectTrees(projectId);
  const portalContainer = usePortalContainer();
  if (!popout) return null;
  const nameOf = (note: PopoutNote) =>
    trees.find(note.documentId)?.file.name ?? note.title ?? t`Note`;
  const last = pageId ? popout.lastFromPage[pageId] : undefined;
  if (!last && popout.notes.length === 0) return null;
  const label = last ? nameOf(last) : t`Notes`;

  return (
    <HoverCard.Root openDelay={300} closeDelay={150}>
      <HoverCard.Trigger asChild>
        <button
          type="button"
          onClick={() => (last ? popout.openNote(last) : popout.show())}
          aria-label={last ? t`Show note ${label}` : t`Show notes`}
          className="focus-ring -my-1 -mr-2.5 flex min-w-0 cursor-pointer items-center gap-1 self-stretch rounded-r-full border-l border-border-subtle py-1 pr-2.5 pl-2 transition-colors first:-ml-2.5 first:rounded-l-full first:border-l-0 first:pl-2.5 hover:bg-ink-fill hover:text-foreground"
        >
          <StickyNote className="size-3 shrink-0" aria-hidden />
          <span className="max-w-32 truncate">{label}</span>
        </button>
      </HoverCard.Trigger>
      {popout.notes.length > 0 ? (
        <HoverCard.Portal container={portalContainer}>
          <HoverCard.Content
            side="top"
            align="end"
            sideOffset={6}
            className={cn(dropdownPanelClass, "z-50 w-56 p-1.5")}
          >
            {popout.notes.map((note) => {
              const from = note.from && note.from === pageId ? t`from this page` : null;
              return (
                <button
                  key={note.documentId}
                  type="button"
                  onClick={() => popout.openNote(note)}
                  className={dropdownRowVariants({
                    selected: !popout.minimized && note.documentId === popout.activeId,
                  })}
                >
                  <span className="min-w-0 flex-1 truncate">{nameOf(note)}</span>
                  {from ? (
                    <span className="shrink-0 text-xs text-muted-foreground">{from}</span>
                  ) : null}
                </button>
              );
            })}
          </HoverCard.Content>
        </HoverCard.Portal>
      ) : null}
    </HoverCard.Root>
  );
}
