import type { NoteChapterLinkResult, NoteLinksResult } from "@meridian/contracts";
import { getJson, HttpResponseError } from "./http-client";

type RequestOptions = {
  signal?: AbortSignal;
};

function notesUrl(projectId: string, suffix = "", draftId?: string | null): string {
  const base = `/api/projects/${encodeURIComponent(projectId)}/notes${suffix}`;
  if (!draftId) return base;
  return `${base}?${new URLSearchParams({ draftId }).toString()}`;
}

export async function listProjectNoteLinks(
  projectId: string,
  draftId?: string | null,
  options?: RequestOptions,
): Promise<NoteLinksResult> {
  return getJson<NoteLinksResult>(notesUrl(projectId, "", draftId), {
    signal: options?.signal,
  });
}

export async function getNoteChapterLink(
  projectId: string,
  noteId: string,
  draftId?: string | null,
  options?: RequestOptions,
): Promise<NoteChapterLinkResult | null> {
  try {
    return await getJson<NoteChapterLinkResult>(
      notesUrl(projectId, `/${encodeURIComponent(noteId)}/chapter-link`, draftId),
      { signal: options?.signal },
    );
  } catch (error) {
    if (error instanceof HttpResponseError && error.status === 404) return null;
    throw error;
  }
}
