import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import { Plus } from "lucide-react";
import { useMemo } from "react";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { Button } from "@/components/ui/button";
import { followLinkFrom } from "@/core/editor/links";
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import type { TreeFile } from "@/core/project-tree/tree-view";
import { armEditorFocus } from "@/features/editor/focus-on-open";
import { ReferenceCard } from "@/features/editor/references/ReferenceCard";
import type { ChapterReferenceItem } from "@/features/editor/references/useChapterReferences";
import { linkKindIcon } from "@/features/editor/surfaces/link/link-helpers";
import { owningFolderOfPath } from "@/features/editor/surfaces/link/link-location";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useOptionalNotePopout } from "./note-popout-context";

const NoteIcon = linkKindIcon("note");

function folderLabelOf(folderPath: string): string | null {
  if (!folderPath) return null;
  const slash = folderPath.lastIndexOf("/");
  return slash >= 0 ? folderPath.slice(slash + 1) : folderPath;
}

function notesFolderFor(folderPath: string): string {
  return folderPath ? `${folderPath}/.context` : ".context";
}

/**
 * The popout's home tab. Follows whichever document is on screen (listing its referenced notes,
 * then the notes in its folder, plus a New note button that saves into that folder's `.context/`).
 * When no document is on screen, lists recently opened notes and every note grouped by folder.
 */
export function NotePopoutHome({
  projectId,
  visibleDocumentId,
}: {
  projectId: string;
  visibleDocumentId: string | null;
}) {
  const popout = useOptionalNotePopout();
  const page = visibleDocumentId && popout ? (popout.pages[visibleDocumentId] ?? null) : null;
  const version = page?.draftId ? draftTreeVersion(page.draftId) : LIVE_VERSION;
  const trees = useProjectTrees(projectId, { version });
  const { create } = useCreateLinkedDocument(projectId, version);

  const pagePlace = visibleDocumentId ? trees.find(visibleDocumentId) : null;
  const pageName = pagePlace?.file.name ?? t`this page`;
  const owningFolder = pagePlace ? owningFolderOfPath(pagePlace.file.path) : "";
  const folderLabel = folderLabelOf(owningFolder);
  const notesFolderPath = notesFolderFor(owningFolder);
  const targetScheme = pagePlace?.source.scheme === "home" ? "home" : "space";

  const referenced = page?.references ?? [];
  const referencedIds = useMemo(
    () => new Set(referenced.map((item) => item.documentId).filter(Boolean)),
    [referenced],
  );

  const folderNotes = useMemo<readonly TreeFile[]>(() => {
    if (!visibleDocumentId || !pagePlace) return [];
    const tree = trees.tree(pagePlace.source.id);
    const notesDir = tree?.findFolder(notesFolderPath);
    if (!tree || !notesDir) return [];
    return tree
      .children(notesDir.entryId)
      .filter(
        (entry): entry is TreeFile => entry.kind === "file" && !referencedIds.has(entry.documentId),
      );
  }, [notesFolderPath, pagePlace, referencedIds, trees, visibleDocumentId]);

  const allNotesByFolder = useMemo<
    readonly { folder: string; notes: readonly TreeFile[] }[]
  >(() => {
    if (visibleDocumentId) return [];
    const spaceSource = trees.sources.find((source) => source.scheme === "space");
    const spaceTree = spaceSource ? trees.tree(spaceSource.id) : null;
    if (!spaceTree) return [];
    const grouped = new Map<string, TreeFile[]>();
    for (const file of spaceTree.files()) {
      if (classifyDocumentKind(file.path) !== "note") continue;
      const folder = owningFolderOfPath(file.path);
      const list = grouped.get(folder) ?? [];
      list.push(file);
      grouped.set(folder, list);
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => {
        if (a === b) return 0;
        if (!a) return -1;
        if (!b) return 1;
        return a.localeCompare(b);
      })
      .map(([folder, notes]) => ({ folder, notes }));
  }, [trees, visibleDocumentId]);

  if (!popout) return null;

  const folderOfNote = (documentId: string | null): string | null => {
    if (!documentId) return null;
    const found = trees.find(documentId);
    if (!found) return null;
    return owningFolderOfPath(found.file.path) || null;
  };

  const openReferenced = (item: ChapterReferenceItem) => {
    if (page?.editor && !page.editor.isDestroyed) {
      followLinkFrom(page.editor, { ref: item.ref, href: item.href });
      return;
    }
    if (item.documentId) {
      popout.openNote({
        documentId: item.documentId,
        title: item.title,
        from: visibleDocumentId ?? undefined,
      });
    }
  };

  const openTreeNote = (file: TreeFile) => {
    popout.openNote({
      documentId: file.documentId,
      title: file.name,
      from: visibleDocumentId ?? undefined,
    });
  };

  const handleNewNote = () => {
    const name = t`Untitled note`;
    const folderPath = visibleDocumentId ? notesFolderPath : ".context";
    const scheme = visibleDocumentId ? targetScheme : "space";
    const made = create({ scheme, folderPath, name, provisional: true });
    if (!made) return;
    armEditorFocus(made.node);
    popout.openNote({
      documentId: made.node,
      title: name,
      from: visibleDocumentId ?? undefined,
      document: { kind: "new", documentId: made.node, name },
    });
  };

  const newButtonLabel =
    visibleDocumentId && folderLabel ? t`New note in ${folderLabel}` : t`New note`;

  return (
    <div
      data-note-popout-home-body
      className="app-scroll flex h-full flex-col gap-4 overflow-y-auto p-3"
    >
      {visibleDocumentId ? (
        <>
          {referenced.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h3 className="px-1 text-[11px] font-medium text-muted-foreground">
                {t`Referenced in ${pageName}`}
              </h3>
              <div className="flex flex-col gap-2">
                {referenced.map((item) => (
                  <ReferenceCard
                    key={item.key}
                    projectId={projectId}
                    documentId={item.documentId}
                    title={
                      item.documentId
                        ? (trees.find(item.documentId)?.file.name ?? item.title)
                        : item.title
                    }
                    subtitle={item.subtitle ?? folderOfNote(item.documentId)}
                    icon={NoteIcon}
                    ariaLabel={t`Open note ${item.title}`}
                    onClick={() => openReferenced(item)}
                    dataKind="note"
                  />
                ))}
              </div>
            </section>
          ) : null}

          {folderNotes.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h3 className="px-1 text-[11px] font-medium text-muted-foreground">
                {folderLabel ? t`In ${folderLabel}` : t`In this space`}
              </h3>
              <div className="flex flex-col gap-2">
                {folderNotes.map((file) => (
                  <ReferenceCard
                    key={file.documentId}
                    projectId={projectId}
                    documentId={file.documentId}
                    title={file.name}
                    icon={NoteIcon}
                    ariaLabel={t`Open note ${file.name}`}
                    onClick={() => openTreeNote(file)}
                    dataKind="note"
                  />
                ))}
              </div>
            </section>
          ) : null}

          {referenced.length === 0 && folderNotes.length === 0 ? (
            <p className="px-1 py-4 text-xs text-muted-foreground">
              {t`No notes for ${pageName} yet.`}
            </p>
          ) : null}
        </>
      ) : (
        <>
          {popout.recentNotes.length > 0 ? (
            <section className="flex flex-col gap-2">
              <h3 className="px-1 text-[11px] font-medium text-muted-foreground">
                {t`Recently opened`}
              </h3>
              <div className="flex flex-col gap-2">
                {popout.recentNotes.map((note) => {
                  const title = trees.find(note.documentId)?.file.name ?? note.title ?? t`Note`;
                  return (
                    <ReferenceCard
                      key={note.documentId}
                      projectId={projectId}
                      documentId={note.documentId}
                      title={title}
                      subtitle={folderOfNote(note.documentId)}
                      icon={NoteIcon}
                      ariaLabel={t`Open note ${title}`}
                      onClick={() => popout.openNote(note)}
                      dataKind="note"
                    />
                  );
                })}
              </div>
            </section>
          ) : null}

          {allNotesByFolder.length > 0 ? (
            <section className="flex flex-col gap-3">
              <h3 className="px-1 text-[11px] font-medium text-muted-foreground">{t`All notes`}</h3>
              {allNotesByFolder.map(({ folder, notes }) => (
                <div key={folder || "__root__"} className="flex flex-col gap-2">
                  <div className="px-1 text-[11px] text-muted-foreground">
                    {folder || t`Top level`}
                  </div>
                  {notes.map((file) => (
                    <ReferenceCard
                      key={file.documentId}
                      projectId={projectId}
                      documentId={file.documentId}
                      title={file.name}
                      icon={NoteIcon}
                      ariaLabel={t`Open note ${file.name}`}
                      onClick={() => openTreeNote(file)}
                      dataKind="note"
                    />
                  ))}
                </div>
              ))}
            </section>
          ) : popout.recentNotes.length === 0 ? (
            <p className="px-1 py-4 text-xs text-muted-foreground">
              {t`No notes in this space yet.`}
            </p>
          ) : null}
        </>
      )}

      <div className="pt-1">
        <Button type="button" variant="outline" size="xs" onClick={handleNewNote}>
          <Plus className="size-3.5" aria-hidden />
          {newButtonLabel}
        </Button>
      </div>
    </div>
  );
}
