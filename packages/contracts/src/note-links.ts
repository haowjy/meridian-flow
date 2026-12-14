import { z } from "zod";
import { isDraftId } from "./ids.js";

export const noteLinksQuery = z
  .object({ draftId: z.string().refine(isDraftId, "Invalid draft ID").optional() })
  .strict();
export type NoteLinksQuery = z.output<typeof noteLinksQuery>;

/**
 * What one note is for. `chapterLink` is the visible `normal` document its first link names,
 * read from the selected Draft; `linkedFrom` are the visible `normal` documents whose Live text
 * links it. A note with neither is for its folder.
 */
export type NoteLink = {
  noteId: string;
  chapterLink: string | null;
  linkedFrom: string[];
};

/** Every note the viewer can read in the view, in id order. */
export type NoteLinksResult = { notes: NoteLink[] };

/** One note's chapter link, for patching `NoteLinksResult` after a `notes-hint`. */
export type NoteChapterLinkResult = { noteId: string; chapterLink: string | null };
