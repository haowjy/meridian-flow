import { t } from "@lingui/core/macro";
import { classifyTreeEntry } from "@meridian/contracts/address";
import { ChevronLeft, ChevronRight, Plus, Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { followLinkFrom } from "@/core/editor/links/editor";
import { draftTreeVersion, useTreeVersion } from "@/core/project-tree/tree-version";
import { ReferenceCard } from "@/features/editor/references/ReferenceCard";
import { linkKindIcon } from "@/features/editor/surfaces/link/link-helpers";
import {
  noteFolderForHolder,
  owningFolderOfPath,
} from "@/features/editor/surfaces/link/link-location";
import { cn } from "@/lib/utils";
import { useOpenInEditor } from "../context/open-project-document";
import { useCreateDocNote } from "./create-doc-note";
import {
  type AllNoteEntry,
  type DocNoteItem,
  folderLeafName,
  useResolvedNoteLinks,
} from "./note-links";
import { useOptionalNotePopout } from "./note-popout-context";

const NoteIcon = linkKindIcon("note");
const FOLDER_NOTES_CAP = 5;

/**
 * The popout's home tab. Follows whichever document is on screen: `+ New note for <Doc>`,
 * `For <Doc>` (prose-linked then chapter-linked), `For <folder>` (unlinked folder notes, capped at
 * 5), and a step to `All notes`. When no document is on screen, shows `All notes` directly.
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
  const draftId = version.view.draft ?? null;
  const trees = useProjectTrees(projectId, { version });
  const spaceSource = trees.sources.find((source) => source.scheme === "space");
  const spaceTree = spaceSource ? trees.tree(spaceSource.id) : null;
  const noteLinks = useResolvedNoteLinks(projectId, draftId, spaceTree);
  const { createNoteForDoc, createUnlinkedNote } = useCreateDocNote(projectId, version);
  const openInEditor = useOpenInEditor(projectId);

  const [view, setView] = useState<"home" | "all">("home");
  const [folderExpanded, setFolderExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [onlyUnlinked, setOnlyUnlinked] = useState(false);

  useEffect(() => {
    setView("home");
    setFolderExpanded(false);
  }, [visibleDocumentId]);

  const pagePlace = visibleDocumentId ? trees.find(visibleDocumentId) : null;
  const pageName = pagePlace?.file.name ?? t`this page`;
  const isNormalDoc = Boolean(
    visibleDocumentId && pagePlace && classifyTreeEntry(pagePlace.file.path) === "normal",
  );
  const holderTarget = visibleDocumentId ? noteFolderForHolder(page?.holderUri ?? null) : null;
  const createTarget = holderTarget ?? { scheme: "space" as const, folderPath: ".context" };
  const owningFolder = holderTarget
    ? owningFolderOfPath(`${holderTarget.folderPath}/_`)
    : pagePlace
      ? owningFolderOfPath(pagePlace.file.path)
      : "";
  const folderLabel = folderLeafName(owningFolder);

  const forDoc = useMemo<readonly DocNoteItem[]>(
    () => (isNormalDoc && visibleDocumentId ? noteLinks.notesFor(visibleDocumentId) : []),
    [isNormalDoc, noteLinks, visibleDocumentId],
  );

  const folderNotes = useMemo(
    () => (visibleDocumentId ? noteLinks.unlinkedFolderNotes(owningFolder) : []),
    [noteLinks, owningFolder, visibleDocumentId],
  );

  const allNotes = noteLinks.allNotes;
  const unlinkedCount = useMemo(
    () => allNotes.filter((entry) => entry.isUnlinked).length,
    [allNotes],
  );

  const filteredAllByFolder = useMemo<
    readonly { folder: string; notes: readonly AllNoteEntry[] }[]
  >(() => {
    const trimmed = query.trim().toLowerCase();
    const list = allNotes.filter((entry) => {
      if (onlyUnlinked && !entry.isUnlinked) return false;
      if (!trimmed) return true;
      return (
        entry.file.name.toLowerCase().includes(trimmed) ||
        entry.forLabel.toLowerCase().includes(trimmed) ||
        entry.folder.toLowerCase().includes(trimmed)
      );
    });
    const grouped = new Map<string, AllNoteEntry[]>();
    for (const entry of list) {
      const bucket = grouped.get(entry.folder) ?? [];
      bucket.push(entry);
      grouped.set(entry.folder, bucket);
    }
    return [...grouped.entries()]
      .sort(([a], [b]) => {
        if (a === b) return 0;
        if (!a) return -1;
        if (!b) return 1;
        return a.localeCompare(b);
      })
      .map(([folder, notes]) => ({ folder, notes }));
  }, [allNotes, onlyUnlinked, query]);

  if (!popout) return null;

  const openNoteViaAdapter = (documentId: string, title?: string) => {
    void openInEditor({
      documentId,
      ...(draftId ? { draftId } : {}),
      ...(visibleDocumentId ? { fromDocumentId: visibleDocumentId } : {}),
      ...(title ? { title } : {}),
    });
  };

  const openDocNote = (item: DocNoteItem) => {
    if (item.reference && page?.editor && !page.editor.isDestroyed) {
      followLinkFrom(page.editor, { ref: item.reference.ref, href: item.reference.href });
      return;
    }
    openNoteViaAdapter(item.documentId, item.title);
  };

  const handleNewNote = () => {
    if (
      isNormalDoc &&
      visibleDocumentId &&
      pagePlace &&
      (pagePlace.source.scheme === "space" || pagePlace.source.scheme === "home")
    ) {
      createNoteForDoc({
        documentId: visibleDocumentId,
        name: pagePlace.file.name,
        path: pagePlace.file.path,
        uri: pagePlace.file.uri,
        scheme: pagePlace.source.scheme,
      });
      return;
    }
    createUnlinkedNote(createTarget, visibleDocumentId ?? undefined);
  };

  const showingAll = !visibleDocumentId || view === "all";

  if (showingAll) {
    return (
      <div
        data-note-popout-home-body
        data-note-popout-view="all"
        className="app-scroll flex h-full flex-col gap-3 overflow-y-auto p-3"
      >
        <div className="flex items-center justify-between gap-2">
          {visibleDocumentId ? (
            <Button
              type="button"
              variant="quiet"
              size="xs"
              onClick={() => setView("home")}
              className="-ml-1.5"
            >
              <ChevronLeft aria-hidden />
              {t`Home`}
            </Button>
          ) : (
            <h3 className={cn(role.subgroupLabel, "px-1")}>{t`All notes`}</h3>
          )}
          <Button type="button" variant="quiet" size="xs" onClick={handleNewNote}>
            <Plus aria-hidden />
            {t`New note`}
          </Button>
        </div>

        {allNotes.length > 0 ? (
          <>
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t`Search notes`}
                aria-label={t`Search notes`}
                className="focus-ring h-7 w-full rounded-md border border-border-subtle bg-background pr-2.5 pl-8 text-xs text-foreground placeholder:text-muted-foreground"
              />
            </div>

            <div className="flex items-center gap-1.5">
              <FilterPill
                active={!onlyUnlinked}
                onClick={() => setOnlyUnlinked(false)}
                label={t`All`}
                count={allNotes.length}
              />
              <FilterPill
                active={onlyUnlinked}
                onClick={() => setOnlyUnlinked(true)}
                label={t`Not linked`}
                count={unlinkedCount}
              />
            </div>

            {filteredAllByFolder.length > 0 ? (
              <div className="flex flex-col gap-3.5 pt-0.5">
                {filteredAllByFolder.map(({ folder, notes }) => (
                  <NoteGroup
                    key={folder || "__root__"}
                    label={folder ? t`In ${folder}` : t`In this space`}
                    count={notes.length}
                    className="gap-1"
                  >
                    {notes.map((entry) => (
                      <button
                        key={entry.file.documentId}
                        type="button"
                        data-all-notes-row={entry.file.documentId}
                        onClick={() => openNoteViaAdapter(entry.file.documentId, entry.file.name)}
                        className="focus-ring flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-ink-fill"
                      >
                        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <NoteIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                          <span className="truncate">{entry.file.name}</span>
                        </span>
                        <span
                          className={cn(
                            "truncate pl-4.5 text-[11px]",
                            entry.isUnlinked ? "text-foreground/80" : "text-muted-foreground",
                          )}
                        >
                          {entry.forLabel}
                        </span>
                      </button>
                    ))}
                  </NoteGroup>
                ))}
              </div>
            ) : (
              <p className={cn(role.emptyLine, "px-1")}>
                {onlyUnlinked && !query.trim()
                  ? t`All notes are linked to a document.`
                  : t`No notes match.`}
              </p>
            )}
          </>
        ) : (
          <p className={cn(role.emptyLine, "px-1")}>{t`No notes in this space yet.`}</p>
        )}
      </div>
    );
  }

  const shownFolderNotes = folderExpanded ? folderNotes : folderNotes.slice(0, FOLDER_NOTES_CAP);
  const remainingFolderNotes = Math.max(0, folderNotes.length - FOLDER_NOTES_CAP);
  const folderDisplayName = folderLabel ?? t`this space`;
  const newButtonLabel = isNormalDoc
    ? t`New note for ${pageName}`
    : folderLabel
      ? t`New note in ${folderLabel}`
      : t`New note`;

  return (
    <div
      data-note-popout-home-body
      data-note-popout-view="home"
      className="app-scroll flex h-full flex-col gap-4 overflow-y-auto p-3"
    >
      {version.ended === undefined ? (
        <div>
          <Button
            type="button"
            variant="quiet"
            size="xs"
            onClick={handleNewNote}
            data-new-note-for-doc
            className="w-full justify-start border border-dashed border-border-subtle px-2.5 py-1.5 hover:border-border"
          >
            <Plus aria-hidden />
            <span className="truncate">{newButtonLabel}</span>
          </Button>
        </div>
      ) : null}

      {isNormalDoc && forDoc.length > 0 ? (
        <NoteGroup label={t`For ${pageName}`} count={forDoc.length}>
          {forDoc.map((item) => (
            <ReferenceCard
              key={item.documentId}
              projectId={projectId}
              documentId={item.documentId}
              title={item.title}
              subtitle={<DocNoteSubtitle folder={item.folder} inText={item.inText} />}
              icon={NoteIcon}
              ariaLabel={t`Open note ${item.title}`}
              onClick={() => openDocNote(item)}
              dataKind="note"
            />
          ))}
        </NoteGroup>
      ) : null}

      {folderNotes.length > 0 ? (
        <NoteGroup
          label={folderLabel ? t`For ${folderLabel}` : t`For this space`}
          count={folderNotes.length}
        >
          {shownFolderNotes.map((file) => (
            <ReferenceCard
              key={file.documentId}
              projectId={projectId}
              documentId={file.documentId}
              title={file.name}
              subtitle={owningFolder || null}
              icon={NoteIcon}
              ariaLabel={t`Open note ${file.name}`}
              onClick={() => openNoteViaAdapter(file.documentId, file.name)}
              dataKind="note"
            />
          ))}
          {remainingFolderNotes > 0 ? (
            <div>
              <Button
                type="button"
                variant="quiet"
                size="xs"
                onClick={() => setFolderExpanded((open) => !open)}
                className="-ml-1.5 text-muted-foreground"
              >
                {folderExpanded
                  ? t`Show fewer`
                  : t`${remainingFolderNotes} more for ${folderDisplayName}`}
              </Button>
            </div>
          ) : null}
        </NoteGroup>
      ) : null}

      {(!isNormalDoc || forDoc.length === 0) && folderNotes.length === 0 ? (
        <p className={cn(role.emptyLine, "px-1")}>{t`No notes for ${pageName} yet.`}</p>
      ) : null}

      <div className="mt-auto border-t border-border-subtle pt-2.5">
        <button
          type="button"
          data-open-all-notes
          onClick={() => setView("all")}
          className="focus-ring flex w-full cursor-pointer items-center justify-between rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-ink-fill hover:text-foreground"
        >
          <span>{t`All notes`}</span>
          <span className="inline-flex items-center gap-1 tabular-nums">
            <span>{allNotes.length}</span>
            <ChevronRight className="size-3.5" aria-hidden />
          </span>
        </button>
      </div>
    </div>
  );
}

function DocNoteSubtitle({ folder, inText }: { folder: string; inText: boolean }) {
  if (!folder && !inText) return null;
  return (
    <span className="inline-flex items-center gap-2">
      {folder ? <span className="truncate">{folder}</span> : null}
      {inText ? <span className="shrink-0 text-foreground/75">{t`in the text`}</span> : null}
    </span>
  );
}

function FilterPill({
  active,
  onClick,
  label,
  count,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  count: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "focus-ring inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
        active
          ? "border-border bg-ink-fill-strong font-medium text-foreground"
          : "border-border-subtle bg-transparent text-muted-foreground hover:bg-ink-fill hover:text-foreground",
      )}
    >
      <span>{label}</span>
      <span className="tabular-nums opacity-75">{count}</span>
    </button>
  );
}

function NoteGroup({
  label,
  count,
  className,
  children,
}: {
  label: string;
  count?: number;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("flex flex-col gap-2", className)}>
      <div className="flex items-baseline gap-1.5 px-1">
        <h3 className={role.subgroupLabel}>{label}</h3>
        {count !== undefined ? (
          <span className="text-[11px] tabular-nums text-muted-foreground/80">{count}</span>
        ) : null}
      </div>
      {children}
    </section>
  );
}
