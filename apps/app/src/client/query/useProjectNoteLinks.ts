import type { NoteLink, NoteLinksResult } from "@meridian/contracts";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { listProjectNoteLinks } from "@/client/api/note-links-api";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";
import { useTreeList } from "./useProjectTree";

const EMPTY_NOTE_LINKS: readonly NoteLink[] = [];

// Pending client-side chapter links survive `GET /notes` refetches triggered by `create()`
// until the server response catches up or `notes-hint` delivers authoritative state.
const pendingChapterLinks = new Map<string, string>();

const pendingKey = (projectId: string, draftKey: string, noteId: string) =>
  `${projectId}\0${draftKey}\0${noteId}`;

function mergePendingLinks(
  projectId: string,
  draftKey: string,
  result: NoteLinksResult,
): NoteLinksResult {
  const prefix = `${projectId}\0${draftKey}\0`;
  const pending: [string, string][] = [];
  for (const [key, chapterLink] of pendingChapterLinks) {
    if (key.startsWith(prefix)) pending.push([key.slice(prefix.length), chapterLink]);
  }
  if (pending.length === 0) return result;

  const byId = new Map(result.notes.map((item) => [item.noteId, item]));
  let changed = false;
  for (const [noteId, chapterLink] of pending) {
    const existing = byId.get(noteId);
    if (existing?.chapterLink === chapterLink) {
      pendingChapterLinks.delete(pendingKey(projectId, draftKey, noteId));
      continue;
    }
    byId.set(
      noteId,
      existing ? { ...existing, chapterLink } : { noteId, chapterLink, linkedFrom: [] },
    );
    changed = true;
  }
  return changed ? { notes: [...byId.values()] } : result;
}

export function setOptimisticNoteChapterLink(
  queryClient: QueryClient,
  projectId: string,
  noteId: string,
  chapterLink: string,
  draftId?: string | null,
): void {
  const draftKey = draftId ?? "live";
  pendingChapterLinks.set(pendingKey(projectId, draftKey, noteId), chapterLink);
  applyCachePatch(queryClient, projectId, noteId, { kind: "set", chapterLink }, draftKey);
}

export function clearOptimisticNoteChapterLink(
  queryClient: QueryClient,
  projectId: string,
  noteId: string,
  draftId?: string | null,
): void {
  const draftKey = draftId ?? "live";
  if (!pendingChapterLinks.delete(pendingKey(projectId, draftKey, noteId))) return;
  void queryClient.invalidateQueries({
    queryKey: projectQueryKeys.noteLinksView(projectId, draftId ?? null),
    exact: true,
  });
}

export function useProjectNoteLinks(
  projectId: string,
  draftId: string | null,
  options?: { enabled?: boolean },
): readonly NoteLink[] {
  const queryClient = useQueryClient();
  const { snapshot } = useTreeList(projectId ? { kind: "project", projectId } : null);
  const treeVersion = snapshot?.version ?? 0;
  const draftKey = draftId ?? "live";
  const enabled = (options?.enabled ?? true) && Boolean(projectId);

  const prevVersion = useRef<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    if (prevVersion.current !== null && prevVersion.current !== treeVersion) {
      void queryClient.invalidateQueries({
        queryKey: projectQueryKeys.noteLinksView(projectId, draftId),
        exact: true,
      });
    }
    prevVersion.current = treeVersion;
  }, [draftId, enabled, projectId, queryClient, treeVersion]);

  const { data } = useQuery({
    queryKey: projectQueryKeys.noteLinksView(projectId, draftId),
    queryFn: async ({ signal }) =>
      mergePendingLinks(
        projectId,
        draftKey,
        await listProjectNoteLinks(projectId, draftId, { signal }),
      ),
    enabled: projectReadEnabled(enabled),
    staleTime: 30_000,
  });
  return data?.notes ?? EMPTY_NOTE_LINKS;
}

export function patchNoteChapterLinkInCache(
  queryClient: QueryClient,
  projectId: string,
  noteId: string,
  update: { kind: "set"; chapterLink: string | null } | { kind: "remove" },
  draftId?: string,
): void {
  if (draftId !== undefined) {
    pendingChapterLinks.delete(pendingKey(projectId, draftId, noteId));
  } else {
    for (const key of pendingChapterLinks.keys()) {
      if (key.startsWith(`${projectId}\0`) && key.endsWith(`\0${noteId}`)) {
        pendingChapterLinks.delete(key);
      }
    }
  }
  applyCachePatch(queryClient, projectId, noteId, update, draftId);
}

function applyCachePatch(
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
