import type {
  DraftId,
  NoteChapterLinkResult,
  NoteLink,
  NoteLinksResult,
} from "@meridian/contracts";
import type { DocumentId, ProjectId, TreeListId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import type { CollabDomain } from "../collab/index.js";
import type { FileAccess } from "../file-policy/index.js";
import { type ProjectRepository, requireSpaceRole } from "../projects/index.js";
import {
  createChapterLinks,
  createTreeReader,
  LIVE_TREE,
  listIdOf,
  type TreeView,
} from "../tree/index.js";

type NoteLinksRequest = { userId: UserId; projectId: ProjectId; draftId?: DraftId };
type NoteLinksInput = { userId: UserId; listId: TreeListId; view: TreeView };

/**
 * What each note is for, both directions, filtered to what the viewer may read. The note's
 * chapter link is read from the view (Draft rooms included); prose links are Live derived rows.
 */
export function createNoteLinks(deps: {
  db: Database;
  collab: Pick<
    CollabDomain,
    "drafts" | "readMarkdownRoom" | "readChapterLinkSummaries" | "readProseNoteLinks"
  >;
  files: Pick<FileAccess, "listAccess">;
  projects: Pick<ProjectRepository, "findForMember">;
}) {
  const tree = createTreeReader(deps.db);
  const chapters = createChapterLinks(
    deps.db,
    { readRoom: deps.collab.readMarkdownRoom, summaries: deps.collab.readChapterLinkSummaries },
    "note",
  );

  async function readable(userId: UserId, view: TreeView, ids: Iterable<DocumentId>) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Set<DocumentId>();
    const granted = await deps.files.listAccess(
      { accountId: userId },
      unique,
      view.kind === "draft" ? { draftViews: new Map(unique.map((id) => [id, view])) } : undefined,
    );
    return new Set(granted.keys());
  }

  async function open({ userId, projectId, draftId }: NoteLinksRequest) {
    await requireSpaceRole({ projects: deps.projects }, projectId, userId, "read");
    const [listId, view] = await Promise.all([
      listIdOf(deps.db, { kind: "project", projectId }),
      draftId ? deps.collab.drafts.viewForDraft(projectId, draftId) : LIVE_TREE,
    ]);
    return listId ? { userId, listId, view } : null;
  }

  async function notesIn({ userId, listId, view }: NoteLinksInput): Promise<NoteLinksResult> {
    const [summaries, prose] = await Promise.all([
      chapters.summaries(view, listId),
      deps.collab.readProseNoteLinks({ listId, view }),
    ]);
    const allowed = await readable(userId, view, [
      ...summaries.flatMap(({ id, ownerId }) => (ownerId ? [id, ownerId] : [id])),
      ...prose.map(({ documentId }) => documentId),
    ]);
    const linkedFrom = new Map<DocumentId, string[]>();
    for (const { documentId, noteId } of prose) {
      if (!allowed.has(documentId)) continue;
      linkedFrom.set(noteId, [...(linkedFrom.get(noteId) ?? []), documentId]);
    }
    const notes: NoteLink[] = summaries.flatMap(({ id, ownerId }) =>
      allowed.has(id)
        ? [
            {
              noteId: id,
              chapterLink: ownerId && allowed.has(ownerId) ? ownerId : null,
              linkedFrom: (linkedFrom.get(id) ?? []).sort(),
            },
          ]
        : [],
    );
    return { notes };
  }

  async function chapterLinkIn(
    input: NoteLinksInput & { noteId: DocumentId },
  ): Promise<NoteChapterLinkResult | null> {
    const { userId, listId, view, noteId } = input;
    const note = (await tree.findByIds(view, [noteId])).get(noteId);
    if (!note || note.listId !== listId || note.kindInTree !== "note") return null;
    const ownerId = await chapters.ownerOf(view, noteId);
    const allowed = await readable(userId, view, ownerId ? [noteId, ownerId] : [noteId]);
    if (!allowed.has(noteId)) return null;
    return { noteId, chapterLink: ownerId && allowed.has(ownerId) ? ownerId : null };
  }

  return {
    async list(request: NoteLinksRequest): Promise<NoteLinksResult> {
      const scope = await open(request);
      return scope ? notesIn(scope) : { notes: [] };
    },
    async chapterLink(
      request: NoteLinksRequest & { noteId: DocumentId },
    ): Promise<NoteChapterLinkResult | null> {
      const scope = await open(request);
      return scope ? chapterLinkIn({ ...scope, noteId: request.noteId }) : null;
    },
  };
}

export type NoteLinks = ReturnType<typeof createNoteLinks>;
