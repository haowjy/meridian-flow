import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { classifyTreeEntry, visibleMountedPath } from "@meridian/contracts/address";
import type { ContextOwner, ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  LoaderCircle,
  type LucideIcon,
  Pencil,
  StickyNote,
} from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { withGone } from "@/components/app/RowWord";
import { contentInset, ListRow, ListRowField } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import type { RowMenu, RowMenuEntry } from "@/components/ui/row-menu";
import type { TreeDirectory, TreeEntry, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { owningFolderOfPath } from "@/features/editor/surfaces/link/link-location";
import { useRevealImport } from "@/features/import/ImportProvider";
import { type ImportedTree, type PendingRow, plainTree, rowId } from "@/features/import/tree-rows";
import { focusWhenFree } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import type { DocNoteItem } from "../note-popout/note-links";
import { CopyRows, CopyRowsProvider } from "./CopyRows";
import type { ContextCreateKind } from "./context-create-kind";
import { parentContextEntryPath } from "./context-entry-name";
import { fileKindIcon } from "./context-file-icon";
import { EntryDestinationPicker } from "./EntryDestinationPicker";
import { EntryNameField } from "./EntryNameField";
import type { DragEntry } from "./entry-drag/entry";
import { useEntryRow } from "./entry-drag/use-entry-row";
import { DropRegion, InsertionLine } from "./tree-drop/DropRegion";
import { type TreeDropTarget, useTreeDropTarget } from "./tree-drop/tree-drop";
import { useCreateEntryForm } from "./use-create-entry-form";
import {
  type EntryCapabilities,
  type EntryCreation,
  useEntryInteraction,
} from "./use-entry-interaction";
import { useRenameEntryForm } from "./use-rename-entry-form";
import type { TreeRowFeedback } from "./use-tree-feedback";

export type TreeNotesEnv = {
  notesFor: (docId: string) => readonly DocNoteItem[];
  storedNotesIn: (folderPath: string) => readonly TreeFile[];
  isDocExpanded: (docId: string) => boolean;
  toggleDoc: (docId: string) => void;
  isFolderNotesExpanded: (folderPath: string) => boolean;
  toggleFolderNotes: (folderPath: string) => void;
  openNote: (documentId: string, options?: { fromDocumentId?: string; title?: string }) => void;
  showInFolder: (file: TreeFile) => void;
  createNoteFor?: (file: TreeFile) => void;
};

export type TreeEnv = {
  projectId: string;
  owner: ContextOwner;
  capabilities: EntryCapabilities;
  scheme: ProjectContextTreeScheme;
  activeDocumentId: string | null;
  changed?: ReadonlySet<string> | null;
  meta?: (file: TreeFile) => ReactNode;
  crossedOut?: (file: TreeFile) => boolean;
  folderEnd?: (dir: TreeDirectory, open: boolean) => ReactNode;
  notes?: TreeNotesEnv;
  creation?: {
    creating: { kind: ContextCreateKind; parentPath: string } | null;
    request: EntryCreation;
    done: () => void;
    createdFile: (node: string) => void;
    createdFolder: string | null;
    setCreatedFolder: (node: string | null) => void;
    placeAt: (folderPath: string) => void;
  };
  onSelectFile: (scheme: ProjectContextTreeScheme, file: TreeFile) => void;
  notices: TreeRowFeedback;
  onRequestDelete: (entries: readonly DragEntry[]) => void;
  editCopy?: (entry: TreeEntry) => (() => void) | null;
  onExtractToSpace?: (dir: TreeDirectory) => void;
  importHere?: {
    folders: boolean;
    start: (
      folder: { entryId: string; path: string; uri: string; name: string } | null,
      kind: "folder" | "files",
    ) => void;
  };
  isExpanded: (entryId: string) => boolean;
  toggleEntry: (entryId: string) => void;
  tree: TreeView;
  rows?: ImportedTree;
  visibleIds?: ReadonlySet<string>;
};

const TreeEnvContext = createContext<TreeEnv | null>(null);

export function TreeEnvProvider({ value, children }: { value: TreeEnv; children: ReactNode }) {
  return (
    <TreeEnvContext.Provider value={value}>
      <CopyRowsProvider projectId={value.projectId} tree={value.tree}>
        {children}
      </CopyRowsProvider>
    </TreeEnvContext.Provider>
  );
}

function useTreeEnv(): TreeEnv {
  const env = useContext(TreeEnvContext);
  if (!env) throw new Error("Tree rows require a scheme environment");
  return env;
}

export function TreeGroup({ depth, children }: { depth: number; children: ReactNode }) {
  return (
    <div className="relative isolate">
      {children}
      <span
        aria-hidden
        className="pointer-events-none absolute -inset-y-1 z-10 border-l border-border-subtle only:hidden"
        style={{ left: contentInset(depth - 1) + 8 }}
      />
    </div>
  );
}

export function TreeChildren({
  parentId,
  parentPath,
  depth,
  parent = null,
}: {
  parentId: string;
  parentPath: string;
  depth: number;
  parent?: DropFolder | null;
}) {
  const env = useTreeEnv();
  const rows = useMemo(() => env.rows ?? plainTree(env.tree), [env.rows, env.tree]);
  const children = parentId ? rows.rows(parentId) : [];
  const shown = children.filter(
    (child) =>
      child.origin === "import" || !env.visibleIds || env.visibleIds.has(child.node.entryId),
  );
  const held = withGone(shown, rowId, env.notices.deleted(parentId));
  return (
    <>
      {held.map((item) => {
        if (item.gone)
          return (
            <ListRow
              key={item.key}
              depth={depth}
              gone
              icon={item.row.kind === "folder" ? Folder : fileKindIcon(item.row.name)}
              title={item.row.name}
              notice={env.notices.word(item.key)}
            />
          );
        const child = item.row;
        return child.origin === "import" ? (
          <PendingTreeRow key={child.id} row={child} depth={depth} />
        ) : child.node.kind === "dir" ? (
          <DirRow key={item.key} dir={child.node} depth={depth} parent={parent} />
        ) : (
          <FileRow key={item.key} file={child.node} depth={depth} parent={parent} />
        );
      })}
      <CopyRows parentId={parentId} depth={depth} />
      {env.creation?.creating?.parentPath === parentPath ? (
        <CreateRow
          kind={env.creation?.creating.kind}
          parentId={parentId}
          parent={parentPath}
          depth={depth}
        />
      ) : null}
      {env.notes ? (
        <FolderNotesSection folderPath={parentPath.replace(/^\/+/, "")} depth={depth} />
      ) : null}
    </>
  );
}

type DropFolder = NonNullable<TreeDropTarget["folder"]>;

const FILE_EDGE_BAND = 1 / 3;
const FOLDER_EDGE_BAND = 1 / 4;

function DirRow({
  dir,
  depth,
  parent,
}: {
  dir: TreeDirectory;
  depth: number;
  parent: DropFolder | null;
}) {
  const env = useTreeEnv();
  const folder: DropFolder = {
    entryId: dir.entryId,
    path: dir.path,
    uri: dir.uri,
    name: dir.name,
  };
  const interaction = useEntryInteraction({
    projectId: env.projectId,
    node: dir,
    owner: env.owner,
    scheme: env.scheme,
    capabilities: env.capabilities,
    create: env.creation?.request,
    onRequestDelete: env.onRequestDelete,
    onEditCopy: env.editCopy?.(dir) ?? undefined,
    onExtractToSpace:
      env.onExtractToSpace && visibleMountedPath(dir.path.replace(/^\/+/, ""))
        ? env.onExtractToSpace
        : undefined,
    arriving: env.creation?.createdFolder === dir.entryId,
    onArrived: () => env.creation?.setCreatedFolder(null),
    importHere: env.importHere
      ? {
          folders: env.importHere.folders,
          start: (kind) => env.importHere?.start(folder, kind),
        }
      : undefined,
  });
  const isOpen = env.isExpanded(dir.entryId);
  const drop = useTreeDropTarget(
    { scheme: env.scheme, treeRootId: env.tree.root.entryId, folder },
    {
      reveal: () => !env.isExpanded(dir.entryId) && env.toggleEntry(dir.entryId),
      edges: { folder: parent, siblingId: dir.entryId, band: FOLDER_EDGE_BAND, after: !isOpen },
    },
  );
  const row = useEntryRow(interaction.entry, { active: false });
  if (interaction.renaming) {
    return (
      <RenameRow options={interaction.rename} depth={depth} icon={isOpen ? FolderOpen : Folder} />
    );
  }

  return (
    <DropRegion state={drop.dropState} flush>
      <InsertionLine edge={drop.edge} inset={contentInset(depth)} />
      <EntryDestinationPicker {...interaction.picker}>
        <ListRow
          ref={interaction.controlRef}
          depth={depth}
          icon={isOpen ? FolderOpen : Folder}
          title={dir.name}
          suffix={dir.suffix}
          onOpen={() => {
            if (env.creation?.creating) env.creation.done();
            env.creation?.placeAt(isOpen ? parentContextEntryPath(dir.path) : dir.path);
            env.toggleEntry(dir.entryId);
          }}
          selected={row.selected}
          controlProps={{ ...row.rowProps, "aria-expanded": isOpen }}
          frameProps={drop.dropProps}
          menu={interaction.menu}
          revealActions
          notice={env.notices.word(dir.entryId) ?? env.folderEnd?.(dir, isOpen)}
          trailing={env.changed?.has(dir.entryId) ? <DraftChangeMark /> : null}
        />
      </EntryDestinationPicker>
      {isOpen ? (
        <TreeGroup depth={depth + 1}>
          <TreeChildren
            parentId={dir.entryId}
            parentPath={dir.path}
            depth={depth + 1}
            parent={folder}
          />
        </TreeGroup>
      ) : null}
    </DropRegion>
  );
}

function PendingTreeRow({ row, depth }: { row: PendingRow; depth: number }) {
  const reveal = useRevealImport();
  const element = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    element.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <ListRow
      ref={element}
      depth={depth}
      icon={Folder}
      title={<span className={role.secondary}>{row.name}</span>}
      onOpen={() => reveal?.(row.importId)}
      trailing={
        <>
          <LoaderCircle aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
          <span className="sr-only">
            <Trans>Import in progress. Show activity</Trans>
          </span>
        </>
      }
    />
  );
}

function FileRow({
  file,
  depth,
  parent,
}: {
  file: TreeFile;
  depth: number;
  parent: DropFolder | null;
}) {
  const env = useTreeEnv();
  const isNormal = classifyTreeEntry(file.path) === "normal";
  const drop = useTreeDropTarget(
    { scheme: env.scheme, treeRootId: env.tree.root.entryId, folder: parent },
    { edges: { folder: parent, siblingId: file.entryId, band: FILE_EDGE_BAND, after: true } },
  );
  const interaction = useEntryInteraction({
    projectId: env.projectId,
    node: file,
    owner: env.owner,
    scheme: env.scheme,
    capabilities: env.capabilities,
    onRequestDelete: env.onRequestDelete,
    onEditCopy: env.editCopy?.(file) ?? undefined,
    onNewNote:
      isNormal && env.notes?.createNoteFor ? () => env.notes?.createNoteFor?.(file) : undefined,
  });
  const active = file.documentId === env.activeDocumentId;
  const row = useEntryRow(interaction.entry, { active });
  if (interaction.renaming) {
    return <RenameRow options={interaction.rename} depth={depth} icon={fileKindIcon(file)} />;
  }

  const docNotes = isNormal && env.notes ? env.notes.notesFor(file.documentId) : [];
  const notesOpen = docNotes.length > 0 && Boolean(env.notes?.isDocExpanded(file.documentId));
  const docFolder = owningFolderOfPath(file.path);

  return (
    <EntryDestinationPicker {...interaction.picker}>
      <InsertionLine edge={drop.edge} inset={contentInset(depth)} />
      <ListRow
        ref={interaction.controlRef}
        depth={depth}
        icon={fileKindIcon(file)}
        title={file.name}
        suffix={file.suffix}
        meta={env.meta?.(file)}
        crossedOut={env.crossedOut?.(file)}
        onOpen={() => env.onSelectFile(env.scheme, file)}
        current={active && "page"}
        selected={row.selected}
        controlProps={row.rowProps}
        frameProps={drop.dropProps}
        menu={interaction.menu}
        revealActions
        accessory={
          docNotes.length > 0 ? (
            <button
              type="button"
              data-doc-notes-toggle={file.documentId}
              aria-expanded={notesOpen}
              aria-label={
                notesOpen ? t`Hide notes for ${file.name}` : t`Show notes for ${file.name}`
              }
              onClick={(event) => {
                event.stopPropagation();
                env.notes?.toggleDoc(file.documentId);
              }}
              className={cn(
                "focus-ring mr-0.5 inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded px-1 py-0.5 text-[11px] tabular-nums transition-colors",
                notesOpen
                  ? "bg-ink-fill text-foreground"
                  : "text-muted-foreground/75 hover:bg-ink-fill-strong hover:text-foreground",
              )}
            >
              <StickyNote className="size-2.5 opacity-75" aria-hidden />
              <span>{docNotes.length}</span>
              {notesOpen ? (
                <ChevronDown className="size-2.5" aria-hidden />
              ) : (
                <ChevronRight className="size-2.5" aria-hidden />
              )}
            </button>
          ) : null
        }
        notice={env.notices.word(file.entryId)}
        trailing={env.changed?.has(file.documentId) ? <DraftChangeMark /> : null}
      />
      {notesOpen ? (
        <TreeGroup depth={depth + 1}>
          {docNotes.map((item) => (
            <NoteReferenceRow
              key={`noteref:${file.documentId}:${item.documentId}`}
              holderDocId={file.documentId}
              holderFolder={docFolder}
              item={item}
              depth={depth + 1}
            />
          ))}
        </TreeGroup>
      ) : null}
    </EntryDestinationPicker>
  );
}

function NoteReferenceRow({
  holderDocId,
  holderFolder,
  item,
  depth,
}: {
  holderDocId: string;
  holderFolder: string;
  item: DocNoteItem;
  depth: number;
}) {
  const env = useTreeEnv();
  const [renaming, setRenaming] = useState(false);
  const canRename = Boolean(item.file && env.capabilities.includes("rename"));

  if (renaming && item.file) {
    return (
      <RenameRow
        options={{
          projectId: env.projectId,
          entryId: item.file.entryId,
          currentName: item.file.name,
          row: item.file,
          kind: "file",
          onDone: () => setRenaming(false),
        }}
        depth={depth}
        icon={StickyNote}
      />
    );
  }

  const actions: RowMenuEntry[] = [
    { id: "open", label: <Trans>Open</Trans>, icon: StickyNote },
    ...(item.file
      ? [{ id: "show-in-folder", label: <Trans>Show in folder</Trans>, icon: FolderOpen }]
      : []),
    ...(canRename ? [{ id: "rename", label: <Trans>Rename</Trans>, icon: Pencil }] : []),
  ];

  const menu: RowMenu = {
    groups: [actions],
    onSelect: (id) => {
      if (id === "open") {
        env.notes?.openNote(item.documentId, {
          fromDocumentId: holderDocId,
          title: item.title,
        });
      } else if (id === "show-in-folder" && item.file) {
        env.notes?.showInFolder(item.file);
      } else if (id === "rename" && canRename) {
        setRenaming(true);
      }
    },
  };

  const folderHint =
    item.folder !== holderFolder ? (item.folder ? item.folder : t`space`) : undefined;

  return (
    <ListRow
      depth={depth}
      dimmed
      icon={StickyNote}
      title={item.title}
      meta={folderHint}
      onOpen={() =>
        env.notes?.openNote(item.documentId, {
          fromDocumentId: holderDocId,
          title: item.title,
        })
      }
      frameProps={{ "data-note-ref-row": `${holderDocId}:${item.documentId}` }}
      menu={menu}
      revealActions
    />
  );
}

function FolderNotesSection({ folderPath, depth }: { folderPath: string; depth: number }) {
  const env = useTreeEnv();
  const notes = env.notes?.storedNotesIn(folderPath) ?? [];
  if (notes.length === 0) return null;
  const isOpen = Boolean(env.notes?.isFolderNotesExpanded(folderPath));
  return (
    <>
      <ListRow
        depth={depth}
        dimmed
        icon={isOpen ? ChevronDown : ChevronRight}
        leading={<StickyNote className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        title={t`Notes`}
        meta={notes.length}
        onOpen={() => env.notes?.toggleFolderNotes(folderPath)}
        controlProps={{
          "aria-expanded": isOpen,
        }}
        frameProps={{
          "data-folder-notes-row": folderPath || "__root__",
        }}
      />
      {isOpen ? (
        <TreeGroup depth={depth + 1}>
          {notes.map((noteFile) => (
            <StoredNoteRow key={noteFile.entryId} file={noteFile} depth={depth + 1} />
          ))}
        </TreeGroup>
      ) : null}
    </>
  );
}

function StoredNoteRow({ file, depth }: { file: TreeFile; depth: number }) {
  const env = useTreeEnv();
  const interaction = useEntryInteraction({
    projectId: env.projectId,
    node: file,
    owner: env.owner,
    scheme: env.scheme,
    capabilities: env.capabilities,
    onRequestDelete: env.onRequestDelete,
    onEditCopy: env.editCopy?.(file) ?? undefined,
  });
  const row = useEntryRow(interaction.entry, { active: false });
  if (interaction.renaming) {
    return <RenameRow options={interaction.rename} depth={depth} icon={StickyNote} />;
  }

  return (
    <EntryDestinationPicker {...interaction.picker}>
      <ListRow
        ref={interaction.controlRef}
        depth={depth}
        dimmed
        icon={StickyNote}
        title={file.name}
        suffix={file.suffix}
        onOpen={() => env.notes?.openNote(file.documentId, { title: file.name })}
        selected={row.selected}
        controlProps={row.rowProps}
        frameProps={{ "data-stored-note-row": file.documentId }}
        menu={interaction.menu}
        revealActions
        notice={env.notices.word(file.entryId)}
        trailing={env.changed?.has(file.documentId) ? <DraftChangeMark /> : null}
      />
    </EntryDestinationPicker>
  );
}

function DraftChangeMark() {
  return (
    <span className="mx-1 size-1.5 shrink-0 rounded-full bg-primary">
      <span className="sr-only">
        <Trans>, changed in the draft</Trans>
      </span>
    </span>
  );
}

function RenameRow({
  options,
  depth,
  icon,
}: {
  options: Parameters<typeof useRenameEntryForm>[0];
  depth: number;
  icon: LucideIcon;
}) {
  const env = useTreeEnv();
  const form = useRenameEntryForm({ ...options, list: env.tree.list });
  return (
    <ListRowField depth={depth} icon={icon}>
      <EntryNameField form={form} label={t`Rename`} />
    </ListRowField>
  );
}

function CreateRow({
  kind,
  parentId,
  parent,
  depth,
}: {
  kind: ContextCreateKind;
  parentId: string;
  parent: string;
  depth: number;
}) {
  const env = useTreeEnv();
  const creation = env.creation;
  if (!creation) throw new Error("Create row requires creation capability");
  const [opener] = useState(() => document.activeElement);
  const form = useCreateEntryForm({
    projectId: env.projectId,
    scheme: env.scheme,
    kind,
    parentId,
    parent,
    tree: env.tree,
    onDone: creation.done,
    onCancel: () => {
      creation.done();
      if (opener instanceof HTMLElement) focusWhenFree(opener);
    },
    onCreated: kind === "file" ? creation.createdFile : creation.setCreatedFolder,
  });
  return (
    <ListRowField depth={depth} icon={form.icon}>
      <EntryNameField form={form} label={form.placeholder} placeholder={form.placeholder} />
    </ListRowField>
  );
}
