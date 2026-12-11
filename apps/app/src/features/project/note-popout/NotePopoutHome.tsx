import { t } from "@lingui/core/macro";
import { classifyDocumentKind } from "@meridian/contracts/address";
import { Plus } from "lucide-react";
import { useMemo } from "react";
import { documentTabKey } from "@/client/project-shell/main-tabs";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { Button } from "@/components/ui/button";
import { followLinkFrom } from "@/core/editor/links";
import { draftTreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import type { TreeFile } from "@/core/project-tree/tree-view";
import { armEditorFocus } from "@/features/editor/focus-on-open";
import { ReferenceCard } from "@/features/editor/references/ReferenceCard";
import { linkKindIcon } from "@/features/editor/surfaces/link/link-helpers";
import {
  noteFolderForHolder,
  noteFolderOf,
  owningFolderOfPath,
} from "@/features/editor/surfaces/link/link-location";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useOpenInEditor } from "../context/open-project-document";
import { useOpenCreatedDocument } from "../review-launch";
import { type NoteReference, useOptionalNotePopout } from "./note-popout-context";

const NoteIcon = linkKindIcon("note");

function folderLabelOf(folderPath: string): string | null {
  if (!folderPath) return null;
  const slash = folderPath.lastIndexOf("/");
  return slash >= 0 ? folderPath.slice(slash + 1) : folderPath;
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
  const shownVersion = useTreeVersion();
  const page = visibleDocumentId && popout ? (popout.pages[visibleDocumentId] ?? null) : null;
  const version = page?.draftId ? draftTreeVersion(page.draftId) : shownVersion;
  const trees = useProjectTrees(projectId, { version });
  const { create } = useCreateLinkedDocument(projectId, version);
  const openInEditor = useOpenInEditor(projectId);
  const openCreated = useOpenCreatedDocument(page?.draftId ?? undefined);

  const pagePlace = visibleDocumentId ? trees.find(visibleDocumentId) : null;
  const pageName = pagePlace?.file.name ?? t`this page`;
  const holderTarget = visibleDocumentId ? noteFolderForHolder(page?.holderUri ?? null) : null;
  const createTarget = holderTarget ?? { scheme: "space" as const, folderPath: ".context" };
  const owningFolder = holderTarget
    ? owningFolderOfPath(`${holderTarget.folderPath}/_`)
    : pagePlace
      ? owningFolderOfPath(pagePlace.file.path)
      : "";
  const folderLabel = folderLabelOf(owningFolder);
  const notesFolderPath = pagePlace ? noteFolderOf(pagePlace.file.path) : createTarget.folderPath;

  const referenced = page?.references ?? [];
  const referencedIds = useMemo(
    () => new Set(referenced.map((item) => item.documentId)),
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

  const nameOf = (documentId: string, fallback?: string) =>
    trees.find(documentId)?.file.name ?? fallback ?? t`Note`;

  const folderOfNote = (documentId: string): string | null => {
    const found = trees.find(documentId);
    if (!found) return null;
    return owningFolderOfPath(found.file.path) || null;
  };

  const openNoteViaAdapter = (documentId: string, title?: string) => {
    void openInEditor({
      documentId,
      ...(page?.draftId ? { draftId: page.draftId } : {}),
      ...(visibleDocumentId ? { fromDocumentId: visibleDocumentId } : {}),
      ...(title ? { title } : {}),
    });
  };

  const openReferenced = (item: NoteReference) => {
    if (page?.editor && !page.editor.isDestroyed) {
      followLinkFrom(page.editor, { ref: item.ref, href: item.href });
      return;
    }
    openNoteViaAdapter(item.documentId, nameOf(item.documentId, item.title));
  };

  const handleNewNote = () => {
    const name = t`Untitled note`;
    const made = create({
      scheme: createTarget.scheme,
      folderPath: createTarget.folderPath,
      name,
      provisional: true,
    });
    if (!made) return;
    armEditorFocus(made.node);
    void openCreated(
      {
        documentId: made.node,
        contextLocation: { scheme: createTarget.scheme, path: made.path },
        documentName: name,
        ...(visibleDocumentId ? { opener: documentTabKey(visibleDocumentId) } : {}),
      },
      async () => {
        await openInEditor({
          documentId: made.node,
          title: name,
          ...(visibleDocumentId ? { fromDocumentId: visibleDocumentId } : {}),
        });
      },
    );
  };

  const createFolderLabel = holderTarget
    ? folderLabelOf(owningFolderOfPath(`${holderTarget.folderPath}/_`))
    : null;
  const newButtonLabel =
    visibleDocumentId && createFolderLabel ? t`New note in ${createFolderLabel}` : t`New note`;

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
                {referenced.map((item) => {
                  const title = nameOf(item.documentId, item.title);
                  return (
                    <ReferenceCard
                      key={item.key}
                      projectId={projectId}
                      documentId={item.documentId}
                      title={title}
                      subtitle={item.subtitle ?? folderOfNote(item.documentId)}
                      icon={NoteIcon}
                      ariaLabel={t`Open note ${title}`}
                      onClick={() => openReferenced(item)}
                      dataKind="note"
                    />
                  );
                })}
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
                    onClick={() => openNoteViaAdapter(file.documentId, file.name)}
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
                  const title = nameOf(note.documentId, note.title);
                  return (
                    <ReferenceCard
                      key={note.documentId}
                      projectId={projectId}
                      documentId={note.documentId}
                      title={title}
                      subtitle={folderOfNote(note.documentId)}
                      icon={NoteIcon}
                      ariaLabel={t`Open note ${title}`}
                      onClick={() => openNoteViaAdapter(note.documentId, title)}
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
                      onClick={() => openNoteViaAdapter(file.documentId, file.name)}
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
