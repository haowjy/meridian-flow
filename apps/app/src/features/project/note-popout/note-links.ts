import { t } from "@lingui/core/macro";
import type { NoteLink } from "@meridian/contracts";
import { classifyTreeEntry } from "@meridian/contracts/address";
import { entryTitle } from "@meridian/contracts/protocol";
import { useMemo } from "react";
import { useProjectNoteLinks } from "@/client/query/useProjectNoteLinks";
import type { TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { owningFolderOfPath } from "@/features/editor/surfaces/link/link-location";
import {
  type ActivePageNotes,
  type NoteReference,
  useOptionalNotePopout,
} from "./note-popout-context";

export type DocNoteItem = {
  documentId: string;
  title: string;
  folder: string;
  inText: boolean;
  file: TreeFile | null;
  reference?: NoteReference;
};

export type AllNoteEntry = {
  file: TreeFile;
  folder: string;
  chapterLinkDoc: TreeFile | null;
  forDocs: readonly TreeFile[];
  isUnlinked: boolean;
  forLabel: string;
};

export type ResolvedNoteLinks = {
  notesFor: (docId: string) => readonly DocNoteItem[];
  unlinkedFolderNotes: (folderPath: string) => readonly TreeFile[];
  storedNotesIn: (folderPath: string) => readonly TreeFile[];
  allNotes: readonly AllNoteEntry[];
  noteInfo: (noteId: string) => AllNoteEntry | null;
};

const EMPTY_DOC_NOTES: readonly DocNoteItem[] = [];
const EMPTY_FILES: readonly TreeFile[] = [];

export function folderLeafName(folderPath: string): string | null {
  if (!folderPath) return null;
  const slash = folderPath.lastIndexOf("/");
  return slash >= 0 ? folderPath.slice(slash + 1) : folderPath;
}

export function formatForDocsLabel(forDocs: readonly TreeFile[], folderPath: string): string {
  if (forDocs.length === 0) {
    const leaf = folderLeafName(folderPath);
    return leaf ? t`for ${leaf}` : t`for this space`;
  }
  const first = forDocs[0];
  const second = forDocs[1];
  if (forDocs.length === 1 && first) return t`for ${entryTitle(first)}`;
  if (forDocs.length === 2 && first && second)
    return t`for ${entryTitle(first)}, ${entryTitle(second)}`;
  if (first && second)
    return t`for ${entryTitle(first)}, ${entryTitle(second)} +${forDocs.length - 2}`;
  return t`for this space`;
}

function compareFiles(a: TreeFile, b: TreeFile): number {
  return a.name.localeCompare(b.name, undefined, { numeric: true });
}

export function buildResolvedNoteLinks(
  spaceTree: TreeView | null,
  serverNotes: readonly NoteLink[],
  openPages: Readonly<Record<string, ActivePageNotes>>,
): ResolvedNoteLinks {
  const noteFileById = new Map<string, TreeFile>();
  const normalDocById = new Map<string, TreeFile>();
  const storedByFolder = new Map<string, TreeFile[]>();

  if (spaceTree) {
    for (const file of spaceTree.files()) {
      const kind = classifyTreeEntry(file.path);
      if (kind === "note") {
        noteFileById.set(file.documentId, file);
        const folder = owningFolderOfPath(file.path);
        const bucket = storedByFolder.get(folder) ?? [];
        bucket.push(file);
        storedByFolder.set(folder, bucket);
      } else if (kind === "normal") {
        normalDocById.set(file.documentId, file);
      }
    }
  }

  for (const list of storedByFolder.values()) list.sort(compareFiles);

  const serverByNoteId = new Map<string, NoteLink>();
  for (const item of serverNotes) serverByNoteId.set(item.noteId, item);

  // Live prose references from any currently open normal document override the server's
  // `linkedFrom` for that document so Files badges, SidebarNotesRow, and Popout Home always agree.
  const openPageNoteIds = new Map<string, Set<string>>();
  for (const [docId, page] of Object.entries(openPages)) {
    const set = new Set<string>();
    for (const ref of page.references) set.add(ref.documentId);
    openPageNoteIds.set(docId, set);
  }

  // Build chapter-link reverse map (docId -> noteIds) and per-note resolved associations.
  const chapterLinkedToDoc = new Map<string, string[]>();
  const proseLinkedFromServer = new Map<string, string[]>();
  const allNotes: AllNoteEntry[] = [];
  const noteInfoById = new Map<string, AllNoteEntry>();

  for (const noteFile of noteFileById.values()) {
    const noteId = noteFile.documentId;
    const server = serverByNoteId.get(noteId);
    const chapterLinkId =
      server?.chapterLink && normalDocById.has(server.chapterLink) ? server.chapterLink : null;
    const chapterLinkDoc = chapterLinkId ? (normalDocById.get(chapterLinkId) ?? null) : null;

    if (chapterLinkId) {
      const list = chapterLinkedToDoc.get(chapterLinkId) ?? [];
      list.push(noteId);
      chapterLinkedToDoc.set(chapterLinkId, list);
    }

    const forDocIds = new Set<string>();
    if (chapterLinkId) forDocIds.add(chapterLinkId);

    if (server) {
      for (const docId of server.linkedFrom) {
        if (!normalDocById.has(docId)) continue;
        if (openPageNoteIds.has(docId)) continue;
        forDocIds.add(docId);
        const list = proseLinkedFromServer.get(docId) ?? [];
        list.push(noteId);
        proseLinkedFromServer.set(docId, list);
      }
    }

    for (const [docId, refSet] of openPageNoteIds) {
      if (!normalDocById.has(docId)) continue;
      if (refSet.has(noteId)) forDocIds.add(docId);
    }

    const forDocs: TreeFile[] = [];
    for (const docId of forDocIds) {
      const doc = normalDocById.get(docId);
      if (doc) forDocs.push(doc);
    }
    forDocs.sort(compareFiles);

    const folder = owningFolderOfPath(noteFile.path);
    const entry: AllNoteEntry = {
      file: noteFile,
      folder,
      chapterLinkDoc,
      forDocs,
      isUnlinked: forDocs.length === 0,
      forLabel: formatForDocsLabel(forDocs, folder),
    };
    allNotes.push(entry);
    noteInfoById.set(noteId, entry);
  }

  allNotes.sort((a, b) => compareFiles(a.file, b.file));

  const unlinkedByFolder = new Map<string, TreeFile[]>();
  for (const entry of allNotes) {
    if (!entry.isUnlinked) continue;
    const list = unlinkedByFolder.get(entry.folder) ?? [];
    list.push(entry.file);
    unlinkedByFolder.set(entry.folder, list);
  }

  const docNotesCache = new Map<string, readonly DocNoteItem[]>();
  const notesFor = (docId: string): readonly DocNoteItem[] => {
    const cached = docNotesCache.get(docId);
    if (cached) return cached;

    const seen = new Set<string>();
    const items: DocNoteItem[] = [];

    // (a) Prose-linked notes first, in order of appearance.
    const openPage = openPages[docId];
    if (openPage) {
      for (const ref of openPage.references) {
        if (seen.has(ref.documentId)) continue;
        const file = noteFileById.get(ref.documentId) ?? null;
        // If the target is in this space, require it to still be a visible note (not trashed).
        if (!file && spaceTree?.findDocument(ref.documentId)) continue;
        seen.add(ref.documentId);
        items.push({
          documentId: ref.documentId,
          title: file ? entryTitle(file) : ref.title,
          folder: file ? owningFolderOfPath(file.path) : "",
          inText: true,
          file,
          reference: ref,
        });
      }
    } else {
      const serverProse = proseLinkedFromServer.get(docId) ?? [];
      const files = serverProse
        .map((id) => noteFileById.get(id))
        .filter((f): f is TreeFile => f !== undefined)
        .sort(compareFiles);
      for (const file of files) {
        if (seen.has(file.documentId)) continue;
        seen.add(file.documentId);
        items.push({
          documentId: file.documentId,
          title: entryTitle(file),
          folder: owningFolderOfPath(file.path),
          inText: true,
          file,
        });
      }
    }

    // (b) Chapter-linked notes next, deduplicated against (a).
    const chapterNotes = (chapterLinkedToDoc.get(docId) ?? [])
      .filter((id) => !seen.has(id))
      .map((id) => noteFileById.get(id))
      .filter((f): f is TreeFile => f !== undefined)
      .sort(compareFiles);
    for (const file of chapterNotes) {
      seen.add(file.documentId);
      items.push({
        documentId: file.documentId,
        title: entryTitle(file),
        folder: owningFolderOfPath(file.path),
        inText: false,
        file,
      });
    }

    const result = items.length > 0 ? items : EMPTY_DOC_NOTES;
    docNotesCache.set(docId, result);
    return result;
  };

  return {
    notesFor,
    unlinkedFolderNotes: (folderPath) => unlinkedByFolder.get(folderPath) ?? EMPTY_FILES,
    storedNotesIn: (folderPath) => storedByFolder.get(folderPath) ?? EMPTY_FILES,
    allNotes,
    noteInfo: (noteId) => noteInfoById.get(noteId) ?? null,
  };
}

export function useResolvedNoteLinks(
  projectId: string,
  draftId: string | null,
  spaceTree: TreeView | null,
  options?: { enabled?: boolean },
): ResolvedNoteLinks {
  const popout = useOptionalNotePopout();
  const serverNotes = useProjectNoteLinks(projectId, draftId, options);
  const openPages = popout?.pages ?? EMPTY_PAGES;
  return useMemo(
    () => buildResolvedNoteLinks(spaceTree, serverNotes, openPages),
    [spaceTree, serverNotes, openPages],
  );
}

const EMPTY_PAGES: Readonly<Record<string, ActivePageNotes>> = {};
