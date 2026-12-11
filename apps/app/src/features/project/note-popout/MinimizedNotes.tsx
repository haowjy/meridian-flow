import { t } from "@lingui/core/macro";
import { StickyNote } from "lucide-react";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { useNotePillHost, useOptionalNotePopout } from "./note-popout-context";

/** The minimized popout inside a document's status pill; a click brings the popout back. */
export function MinimizedNotes({ projectId, active }: { projectId: string; active: boolean }) {
  useNotePillHost(active);
  return active ? <MinimizedNotesButton projectId={projectId} /> : null;
}

export function MinimizedNotesButton({ projectId }: { projectId: string }) {
  const popout = useOptionalNotePopout();
  const trees = useProjectTrees(projectId);
  if (!popout?.minimized || popout.notes.length === 0) return null;
  const active =
    popout.notes.find((note) => note.documentId === popout.activeId) ?? popout.notes[0];
  const title = (active && (trees.find(active.documentId)?.file.name ?? active.title)) || t`Note`;
  const more = popout.notes.length - 1;
  return (
    <button
      type="button"
      onClick={() => popout.setMinimized(false)}
      aria-label={t`Show notes`}
      className="focus-ring -mx-1 flex min-w-0 cursor-pointer items-center gap-1 rounded-full px-1 hover:text-foreground"
    >
      <StickyNote className="size-3 shrink-0" aria-hidden />
      <span className="max-w-32 truncate">{title}</span>
      {more > 0 ? <span className="tabular-nums">+{more}</span> : null}
    </button>
  );
}
