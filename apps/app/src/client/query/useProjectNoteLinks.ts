import type { NoteLink, NoteLinksResult } from "@meridian/contracts";
import { keepPreviousData, type QueryClient, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { listProjectNoteLinks } from "@/client/api/note-links-api";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";
import { useTreeList } from "./useProjectTree";

const EMPTY_NOTE_LINKS: readonly NoteLink[] = [];
const EMPTY_OPTIMISTIC: ReadonlyMap<string, string> = new Map();

// Pending client-side chapter links survive `treeVersion` bumps and in-flight `GET /notes`
// fetches until either the server response catches up or `notes-hint` delivers authoritative state.
const optimisticLinks = new Map<string, Map<string, string>>();
const optimisticListeners = new Set<() => void>();

function optimisticScopeKey(projectId: string, draftKey: string): string {
  return `${projectId}\0${draftKey}`;
}

function emitOptimisticChange(): void {
  for (const listener of optimisticListeners) listener();
}

function subscribeOptimistic(listener: () => void): () => void {
  optimisticListeners.add(listener);
  return () => {
    optimisticListeners.delete(listener);
  };
}

function getOptimisticScope(projectId: string, draftKey: string): ReadonlyMap<string, string> {
  return optimisticLinks.get(optimisticScopeKey(projectId, draftKey)) ?? EMPTY_OPTIMISTIC;
}

export function setOptimisticNoteChapterLink(
  projectId: string,
  noteId: string,
  chapterLink: string,
  draftId?: string | null,
): void {
  const scopeKey = optimisticScopeKey(projectId, draftId ?? "live");
  const current = optimisticLinks.get(scopeKey);
  if (current?.get(noteId) === chapterLink) return;
  const next = new Map(current);
  next.set(noteId, chapterLink);
  optimisticLinks.set(scopeKey, next);
  emitOptimisticChange();
}

export function clearOptimisticNoteChapterLink(
  projectId: string,
  noteId: string,
  draftId?: string | null,
): void {
  let changed = false;
  if (draftId !== undefined) {
    const scopeKey = optimisticScopeKey(projectId, draftId ?? "live");
    const current = optimisticLinks.get(scopeKey);
    if (current?.has(noteId)) {
      const next = new Map(current);
      next.delete(noteId);
      if (next.size === 0) optimisticLinks.delete(scopeKey);
      else optimisticLinks.set(scopeKey, next);
      changed = true;
    }
  } else {
    const prefix = `${projectId}\0`;
    for (const [scopeKey, current] of optimisticLinks) {
      if (!scopeKey.startsWith(prefix) || !current.has(noteId)) continue;
      const next = new Map(current);
      next.delete(noteId);
      if (next.size === 0) optimisticLinks.delete(scopeKey);
      else optimisticLinks.set(scopeKey, next);
      changed = true;
    }
  }
  if (changed) emitOptimisticChange();
}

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
  const draftKey = draftId ?? "live";
  const enabled = (options?.enabled ?? true) && Boolean(projectId);
  const { data } = useQuery({
    queryKey: projectQueryKeys.noteLinksView(projectId, draftId, treeVersion),
    queryFn: ({ signal }) => listProjectNoteLinks(projectId, draftId, { signal }),
    enabled: projectReadEnabled(enabled),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  const optimistic = useSyncExternalStore(
    subscribeOptimistic,
    () => (projectId ? getOptimisticScope(projectId, draftKey) : EMPTY_OPTIMISTIC),
    () => EMPTY_OPTIMISTIC,
  );
  const serverNotes = data?.notes ?? EMPTY_NOTE_LINKS;

  useEffect(() => {
    if (!projectId || optimistic.size === 0 || serverNotes.length === 0) return;
    for (const item of serverNotes) {
      if (optimistic.get(item.noteId) === item.chapterLink) {
        clearOptimisticNoteChapterLink(projectId, item.noteId, draftKey);
      }
    }
  }, [projectId, draftKey, optimistic, serverNotes]);

  return useMemo(() => {
    if (optimistic.size === 0) return serverNotes;
    const merged: NoteLink[] = [];
    const seen = new Set<string>();
    for (const item of serverNotes) {
      const pending = optimistic.get(item.noteId);
      if (pending !== undefined) {
        seen.add(item.noteId);
        merged.push(item.chapterLink === pending ? item : { ...item, chapterLink: pending });
      } else {
        merged.push(item);
      }
    }
    for (const [noteId, chapterLink] of optimistic) {
      if (!seen.has(noteId)) {
        merged.push({ noteId, chapterLink, linkedFrom: [] });
      }
    }
    return merged;
  }, [serverNotes, optimistic]);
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
  clearOptimisticNoteChapterLink(projectId, noteId, draftId);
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
