import type { NoteLink, NoteLinksResult } from "@meridian/contracts";
import { keepPreviousData, type QueryClient, useQuery } from "@tanstack/react-query";
import { listProjectNoteLinks } from "@/client/api/note-links-api";
import { projectQueryKeys } from "./project-query-keys";
import { useTreeList } from "./useProjectTree";

const EMPTY_NOTE_LINKS: readonly NoteLink[] = [];

/**
 * Fetches every readable note's chapter link and prose backlinks for a Space view.
 * Keyed by `(projectId, draftId, treeVersion)` so moves, renames, and Trash refresh the map
 * automatically while keeping previous data on screen during refetches.
 */
export function useProjectNoteLinks(
  projectId: string,
  draftId: string | null,
  options?: { enabled?: boolean },
): readonly NoteLink[] {
  const { snapshot } = useTreeList(projectId ? { kind: "project", projectId } : null);
  const treeVersion = snapshot?.version ?? 0;
  const enabled = (options?.enabled ?? true) && Boolean(projectId);
  const { data } = useQuery({
    queryKey: projectQueryKeys.noteLinksView(projectId, draftId, treeVersion),
    queryFn: ({ signal }) => listProjectNoteLinks(projectId, draftId, { signal }),
    enabled,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  return data?.notes ?? EMPTY_NOTE_LINKS;
}

/**
 * Patches a single note's `chapterLink` across all matching cached `note-links` queries for
 * `projectId` without triggering a Space-wide refetch. Pass `deleted: true` when the note is
 * no longer readable (e.g. 404).
 */
export function patchNoteChapterLinkInCache(
  queryClient: QueryClient,
  projectId: string,
  noteId: string,
  update: { kind: "set"; chapterLink: string | null } | { kind: "remove" },
  draftId?: string,
): void {
  const entries = queryClient.getQueriesData<NoteLinksResult>({
    queryKey: projectQueryKeys.noteLinks(projectId),
  });
  for (const [queryKey, data] of entries) {
    if (!data) continue;
    const keyDraft = queryKey[3];
    if (draftId !== undefined && keyDraft !== draftId) continue;
    if (update.kind === "remove") {
      if (!data.notes.some((item) => item.noteId === noteId)) continue;
      queryClient.setQueryData<NoteLinksResult>(queryKey, {
        notes: data.notes.filter((item) => item.noteId !== noteId),
      });
      continue;
    }
    const existing = data.notes.find((item) => item.noteId === noteId);
    if (existing) {
      if (existing.chapterLink === update.chapterLink) continue;
      queryClient.setQueryData<NoteLinksResult>(queryKey, {
        notes: data.notes.map((item) =>
          item.noteId === noteId ? { ...item, chapterLink: update.chapterLink } : item,
        ),
      });
    } else {
      queryClient.setQueryData<NoteLinksResult>(queryKey, {
        notes: [...data.notes, { noteId, chapterLink: update.chapterLink, linkedFrom: [] }],
      });
    }
  }
}
