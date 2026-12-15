import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  classifyTreeEntry,
  hiddenEntry,
  searchableProsePath,
  UNFILED_ROOT,
} from "@meridian/contracts/address";
import { agentsLocationOf } from "@meridian/contracts/agents";
import {
  isUnownedSource,
  type ProjectContextTreeScheme,
  sourceAddress,
} from "@meridian/contracts/protocol";
import { FilePlus, Folder, FolderPlus } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SourceView } from "@/client/project-shell/store";
import type { TreeViewResult } from "@/client/query/useProjectTree";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { SettledSearchField } from "@/components/ui/search-field";
import { useScrollContainer, useVirtualList, VirtualList } from "@/components/ui/virtual-list";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import type { TreeDirectory, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { withoutHiddenEntries } from "@/core/project-tree/tree-view";
import { owningFolderOfPath } from "@/features/editor/surfaces/link/link-location";
import { destinationOf, isImportScheme } from "@/features/import/destination";
import { type PickKind, useOptionalImports } from "@/features/import/ImportProvider";
import { canPickFolders } from "@/features/import/SelectionPicker";
import { rowId, rowKind } from "@/features/import/tree-rows";
import { useImportedTree } from "@/features/import/use-imported-tree";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { useCreateDocNote } from "../note-popout/create-doc-note";
import { useResolvedNoteLinks } from "../note-popout/note-links";
import { useOpenCreatedDocument } from "../review-launch";
import { SourceViewToggle } from "../shell/sidebar/ChangesSource";
import { type SourceDrop, SourcePane } from "../shell/sidebar/SourcePane";
import { changedWithAncestors, shellChangeTooltip, useShellTreeVersion } from "../tree-version";
import {
  type TreeEnv,
  type TreeNotesEnv,
  VirtualContextTree,
  type VirtualTreeHandle,
} from "./ContextTreeRows";
import type { ContextCreateKind } from "./context-create-kind";
import { parentContextEntryPath } from "./context-entry-name";
import { fileKindIcon } from "./context-file-icon";
import { schemeLabel } from "./context-schemes";
import { ExtractToSpaceDialog } from "./ExtractToSpaceDialog";
import type { DragEntry } from "./entry-drag/entry";
import { matchFileSuggestions, treeFileSuggestions } from "./file-suggestions/file-suggestions";
import { ImportHeaderAction } from "./ImportHeaderAction";
import { useOpenInEditor } from "./open-project-document";
import { useOptionalTreeCreation } from "./TreeCreationProvider";
import { treeFolderIds } from "./tree-expansion-state";
import { revealPlaced, useTreeReveal } from "./tree-reveal";
import { useDeleteContextEntries } from "./use-delete-context-entries";
import type { EntryCapabilities } from "./use-entry-interaction";
import { useTreeExpansion } from "./use-tree-expansion";
import { useTreeFeedback } from "./use-tree-feedback";

const READ_ONLY: EntryCapabilities = ["copy"];

type ContextTreeInput = {
  treeState: TreeViewResult;
  writable: boolean;
  projectId: string;
  editorWorkId: string | null;
  scheme: ProjectContextTreeScheme;
  mountAlias?: string;
  activeDocumentId: string | null;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: TreeFile,
    options?: { focus?: true },
  ) => void;
  onPicked?: () => void;
  rootPath?: string;
  meta?: TreeEnv["meta"];
  folderEnd?: TreeEnv["folderEnd"];
  crossedOut?: TreeEnv["crossedOut"];
  editCopy?: TreeEnv["editCopy"];
  notes?: TreeNotesEnv;
  expandDelete?: (entries: readonly DragEntry[]) => readonly DragEntry[];
  onExtractToSpace?: TreeEnv["onExtractToSpace"];
};

export type ContextTree = ReturnType<typeof useContextTree>;

export function useContextTree({
  treeState,
  writable,
  projectId,
  editorWorkId,
  scheme,
  mountAlias,
  activeDocumentId,
  onSelectFile,
  onPicked,
  rootPath = "",
  meta,
  folderEnd,
  crossedOut,
  editCopy,
  notes,
  expandDelete,
  onExtractToSpace,
}: ContextTreeInput) {
  const controller = useOptionalTreeCreation();
  if (!controller) throw new Error("ContextTreePanel requires a TreeCreationProvider");
  const request = controller.request;
  const creating = useMemo(
    () =>
      request?.scheme === scheme &&
      (request.mountAlias ?? null) === (mountAlias ?? null) &&
      (rootPath === "" || request.parentPath.startsWith(rootPath))
        ? { kind: request.kind, parentPath: request.parentPath }
        : null,
    [request, scheme, mountAlias, rootPath],
  );
  const { requestCreate: requestTreeCreate, completeCreate: onCreateDone } = controller;
  const { tree, isComplete, isError } = treeState;
  const imports = useOptionalImports();
  const importedTree = useImportedTree(tree, scheme, projectId);
  const folderIds = useMemo(() => {
    if (!importedTree || !isComplete) return null;
    return treeFolderIds((parentId) =>
      importedTree
        .rows(parentId ?? importedTree.root.entryId)
        .filter((row) => rowKind(row) === "dir")
        .map(rowId),
    );
  }, [importedTree, isComplete]);
  const { isExpanded, toggleEntry, setExpandedEntryIds } = useTreeExpansion(
    projectId,
    mountAlias
      ? `editor:mount:${mountAlias}`
      : `editor:${scheme}:${scheme === "scratch" ? editorWorkId : "project"}`,
    folderIds,
  );
  const shell = useShellTreeVersion();
  const changed = useMemo(
    () => (shell?.work && scheme === "space" ? changedWithAncestors(tree, shell.changed) : null),
    [shell?.work, shell?.changed, scheme, tree],
  );
  const changeTooltip = useMemo(
    () =>
      shell?.work && scheme === "space" ? (id: string) => shellChangeTooltip(shell, id) : undefined,
    [shell, scheme],
  );
  const [pendingOpen, setPendingOpen] = useState<{ id: string; live: boolean } | null>(null);
  const openWhenListed = useCallback((id: string, options?: { live?: true }) => {
    setPendingOpen({ id, live: options?.live === true });
  }, []);
  const [createdFolder, setCreatedFolder] = useState<string | null>(null);
  const [place, setPlace] = useState<{ folderPath: string; activePath: string | null } | null>(
    null,
  );
  const treeHandle = useRef<VirtualTreeHandle | null>(null);
  const queuedFocus = useRef<string | null>(null);
  const setTreeHandle = useCallback((handle: VirtualTreeHandle | null) => {
    treeHandle.current = handle;
    if (handle && queuedFocus.current) {
      const key = queuedFocus.current;
      queuedFocus.current = null;
      handle.focusKey(key, "start");
    }
  }, []);
  const focusRow = useCallback((key: string) => {
    if (treeHandle.current) {
      queuedFocus.current = null;
      treeHandle.current.focusKey(key, "start");
    } else {
      queuedFocus.current = key;
    }
  }, []);

  const { revealPath, openFolder, activeLocationPath } = useTreeReveal({
    tree,
    activeDocumentId,
    setExpandedEntryIds,
    onFolderRevealed: ({ folderId, openSidebar }) => {
      if (openSidebar) focusRow(`folder:${folderId}`);
    },
  });

  const creatingParent = creating?.parentPath;
  useEffect(() => {
    if (creatingParent !== undefined) revealPath(creatingParent);
  }, [creatingParent, revealPath]);

  const requestCreate = useCallback(
    (kind: ContextCreateKind, parentPath: string) => {
      revealPath(parentPath);
      requestTreeCreate({ scheme, kind, parentPath, ...(mountAlias ? { mountAlias } : {}) });
    },
    [revealPath, requestTreeCreate, scheme, mountAlias],
  );

  const openCreated = useOpenCreatedDocument(undefined, { to: "main", clearPageVersion: true });
  useEffect(() => {
    if (!pendingOpen || !tree) return;
    const entry = tree.entry(pendingOpen.id);
    if (entry?.kind !== "file") return;
    setPendingOpen(null);
    if (pendingOpen.live) {
      onSelectFile(scheme, entry, { focus: true });
      onPicked?.();
      return;
    }
    void openCreated(
      {
        documentId: entry.documentId,
        contextLocation: { scheme, ...(mountAlias ? { mountAlias } : {}), path: entry.path },
        documentName: entry.name,
      },
      async () => onSelectFile(scheme, entry, { focus: true }),
      onPicked,
    );
  }, [pendingOpen, tree, onSelectFile, onPicked, scheme, mountAlias, openCreated]);

  const owner = useMemo(() => ({ workId: editorWorkId }), [editorWorkId]);
  const targetProjectId = tree?.list?.kind === "project" ? tree.list.projectId : projectId;
  const deleteEntries = useDeleteContextEntries(projectId, "tree", undefined, targetProjectId);
  const importScheme =
    writable && imports !== null && rootPath === "" && !mountAlias && isImportScheme(scheme)
      ? scheme
      : null;
  const creates = writable && isUnownedSource(scheme);
  const importable = importScheme !== null;
  const pickImport = imports?.pick;
  const rootFolder = tree?.findFolder(rootPath) ?? null;
  const notices = useTreeFeedback(tree);
  const onRequestDelete = useCallback(
    (entries: readonly DragEntry[]) => {
      deleteEntries(expandDelete ? expandDelete(entries) : entries);
    },
    [deleteEntries, expandDelete],
  );
  const env = useMemo<TreeEnv | null>(
    () =>
      tree && importedTree
        ? ({
            projectId,
            owner,
            scheme,
            capabilities: writable ? ["rename", "move", "copy", "delete"] : READ_ONLY,
            activeDocumentId,
            changed,
            changeTooltip,
            meta,
            folderEnd,
            crossedOut,
            notes,
            creation: creates
              ? {
                  creating,
                  request: requestCreate,
                  done: onCreateDone,
                  createdFile: openWhenListed,
                  createdFolder,
                  setCreatedFolder,
                  placeAt: (folderPath) => setPlace({ folderPath, activePath: activeLocationPath }),
                }
              : undefined,
            onSelectFile: (picked, file) => {
              notices.end();
              setPlace(null);
              onSelectFile(picked, file);
            },
            notices,
            onRequestDelete,
            editCopy,
            onExtractToSpace,
            importHere: importable
              ? {
                  folders: canPickFolders(),
                  start: (folder, kind) => {
                    const destination = destinationOf(scheme, folder);
                    if (!destination || !pickImport) return;
                    pickImport(destination, kind);
                    if (folder) revealPlaced(folder.entryId, [], null);
                  },
                }
              : undefined,
            tree,
            rows: importedTree,
            isExpanded,
            toggleEntry,
          } satisfies TreeEnv)
        : null,
    [
      projectId,
      owner,
      scheme,
      writable,
      creates,
      activeDocumentId,
      activeLocationPath,
      changed,
      changeTooltip,
      meta,
      folderEnd,
      crossedOut,
      notes,
      creating,
      createdFolder,
      onSelectFile,
      notices,
      requestCreate,
      onRequestDelete,
      editCopy,
      onExtractToSpace,
      onCreateDone,
      openWhenListed,
      isExpanded,
      toggleEntry,
      tree,
      importedTree,
      importable,
      pickImport,
    ],
  );

  const placed =
    place && place.activePath === activeLocationPath
      ? place.folderPath
      : activeLocationPath && parentContextEntryPath(activeLocationPath);
  const inRoot = (path: string | null): path is string =>
    path !== null && (rootPath === "" || path === rootPath || path.startsWith(`${rootPath}/`));
  const here = inRoot(placed) && tree?.findFolder(placed) ? placed : rootPath;
  const rootHasStoredNotes = Boolean(
    notes && rootPath === "" && notes.storedNotesIn("").length > 0,
  );
  const empty = Boolean(
    env &&
      isComplete &&
      importedTree &&
      !rootHasStoredNotes &&
      (!rootFolder || importedTree.rows(rootFolder.entryId).length === 0),
  );
  return {
    scheme,
    env,
    tree,
    isComplete,
    isError,
    loaded: Boolean(isComplete && importedTree),
    rootFolder: rootFolder && rootPath !== "" ? rootFolder : null,
    rootPath,
    creates,
    creating,
    here,
    empty,
    requestCreate,
    importScheme,
    pickImport,
    openFolder,
    revealPath,
    openWhenListed,
    setTreeHandle,
    focusRow,
  };
}

export function ContextTreeBody({
  tree,
  label,
  emptyLine = <Trans>No files yet.</Trans>,
}: {
  tree: ContextTree;
  label?: string;
  emptyLine?: ReactNode;
}) {
  const { env, rootFolder, rootPath } = tree;
  const creatingAtMissingRoot =
    rootPath !== "" && !rootFolder && tree.creating?.parentPath === rootPath;
  const showTree = Boolean(
    env && tree.tree && (rootPath === "" || rootFolder || creatingAtMissingRoot),
  );
  const rootParent = useMemo(
    () =>
      rootFolder
        ? {
            entryId: rootFolder.entryId,
            path: rootFolder.path,
            uri: rootFolder.uri,
            name: rootFolder.name,
          }
        : null,
    [rootFolder],
  );
  return (
    <>
      {showTree && env && tree.tree ? (
        <div className="px-2">
          <VirtualContextTree
            env={env}
            rootId={rootFolder?.entryId ?? (creatingAtMissingRoot ? "" : tree.tree.root.entryId)}
            rootPath={rootPath}
            rootParent={rootParent}
            label={label ?? schemeLabel(tree.scheme)}
            handleRef={tree.setTreeHandle}
          />
        </div>
      ) : null}
      {tree.isError ? (
        <InlineErrorRow message={t`You can't open these files.`} />
      ) : !tree.loaded ? (
        <div className="px-2">
          <ListLine iconSlot status>
            <Trans>Loading files…</Trans>
          </ListLine>
        </div>
      ) : tree.empty && !tree.creating ? (
        <div className="px-2">
          <ListLine iconSlot>{emptyLine}</ListLine>
        </div>
      ) : null}
    </>
  );
}

export type ContextTreeSourceView = {
  view: SourceView;
  onChange: (next: SourceView) => void;
  count: number;
  actions: ReactNode;
  body: ReactNode;
};

export function ContextTreePanel({
  drop,
  label,
  extraActions,
  sourceView,
  showAgentFolders = false,
  ...input
}: Omit<
  ContextTreeInput,
  "meta" | "folderEnd" | "crossedOut" | "editCopy" | "notes" | "onExtractToSpace"
> & {
  drop: SourceDrop;
  label?: string;
  extraActions?: ReactNode;
  sourceView?: ContextTreeSourceView;
  showAgentFolders?: boolean;
}) {
  const [extractingFolder, setExtractingFolder] = useState<TreeDirectory | null>(null);
  const full = input.treeState.tree;
  const { scheme: paneScheme } = input;
  const showSpaceNotes = paneScheme === "space" && !input.mountAlias && !input.rootPath;
  const shell = useShellTreeVersion();
  const version = shell?.version ?? LIVE_VERSION;
  const draftId = shell?.showing === "draft" ? shell.draftId : null;
  const noteLinks = useResolvedNoteLinks(input.projectId, draftId, full, {
    enabled: showSpaceNotes,
  });
  const openInEditor = useOpenInEditor(input.projectId);
  const { createNoteForDoc } = useCreateDocNote(input.projectId, version);
  const [expandedNoteDocs, setExpandedNoteDocs] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedFolderNotes, setExpandedFolderNotes] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const revealPathRef = useRef<((path: string) => void) | null>(null);
  const focusRowRef = useRef<((key: string) => void) | null>(null);

  const notesEnv = useMemo<TreeNotesEnv | undefined>(() => {
    if (!showSpaceNotes) return undefined;
    const canCreateNotes = input.writable && version.ended === undefined;
    return {
      notesFor: noteLinks.notesFor,
      storedNotesIn: noteLinks.storedNotesIn,
      isDocExpanded: (docId) => expandedNoteDocs.has(docId),
      toggleDoc: (docId) =>
        setExpandedNoteDocs((current) => {
          const next = new Set(current);
          if (next.has(docId)) next.delete(docId);
          else next.add(docId);
          return next;
        }),
      isFolderNotesExpanded: (folderPath) => expandedFolderNotes.has(folderPath),
      toggleFolderNotes: (folderPath) =>
        setExpandedFolderNotes((current) => {
          const next = new Set(current);
          if (next.has(folderPath)) next.delete(folderPath);
          else next.add(folderPath);
          return next;
        }),
      openNote: (documentId, options) => {
        void openInEditor({
          documentId,
          ...(draftId ? { draftId } : {}),
          ...(options?.fromDocumentId ? { fromDocumentId: options.fromDocumentId } : {}),
          ...(options?.title ? { title: options.title } : {}),
        });
      },
      showInFolder: (file) => {
        const folder = owningFolderOfPath(file.path);
        if (folder) revealPathRef.current?.(folder);
        setExpandedFolderNotes((current) => {
          if (current.has(folder)) return current;
          const next = new Set(current);
          next.add(folder);
          return next;
        });
        requestAnimationFrame(() => focusRowRef.current?.(`file:${file.entryId}`));
      },
      createNoteFor: canCreateNotes
        ? (file) => {
            const made = createNoteForDoc({
              documentId: file.documentId,
              name: file.name,
              path: file.path,
              uri: file.uri,
              scheme: "space",
            });
            if (made) {
              setExpandedNoteDocs((current) => {
                if (current.has(file.documentId)) return current;
                const next = new Set(current);
                next.add(file.documentId);
                return next;
              });
            }
          }
        : undefined,
    };
  }, [
    showSpaceNotes,
    input.writable,
    version.ended,
    noteLinks,
    expandedNoteDocs,
    expandedFolderNotes,
    openInEditor,
    draftId,
    createNoteForDoc,
  ]);

  const treeForPane = useMemo(() => {
    if (!full) return full;
    if (paneScheme !== "space" && paneScheme !== "home") return full;
    return withoutHiddenEntries(full, {
      rootPath: input.rootPath,
      relativePath: showAgentFolders
        ? (path) => agentsLocationOf(sourceAddress(paneScheme, path))?.path
        : undefined,
    });
  }, [full, input.rootPath, paneScheme, showAgentFolders]);
  const paneLabel =
    label ?? (input.rootPath === `/${UNFILED_ROOT}` ? t`Unfiled` : schemeLabel(input.scheme));
  const canExtract =
    input.writable && input.scheme === "space" && !input.rootPath && !input.mountAlias;
  const tree = useContextTree({
    ...input,
    treeState: { ...input.treeState, tree: treeForPane },
    notes: notesEnv,
    onExtractToSpace: canExtract ? setExtractingFolder : undefined,
  });
  revealPathRef.current = tree.revealPath;
  focusRowRef.current = tree.focusRow;
  const { scheme, here, requestCreate, importScheme, pickImport, creating } = tree;
  const creationActions = tree.creates ? (
    <>
      <IconButton label={t`New file`} onClick={() => requestCreate("file", here)}>
        <FilePlus aria-hidden />
      </IconButton>
      <IconButton label={t`New folder`} onClick={() => requestCreate("folder", here)}>
        <FolderPlus aria-hidden />
      </IconButton>
      {importScheme ? (
        <ImportHeaderAction
          scheme={importScheme}
          onPick={(kind: PickKind) => {
            const destination = destinationOf(scheme, null);
            if (destination) pickImport?.(destination, kind);
          }}
        />
      ) : null}
    </>
  ) : undefined;

  const [search, setSearch] = useState<string | null>(null);
  const onShowFiles = sourceView?.onChange;
  useEffect(() => {
    if (creating || showAgentFolders) setSearch(null);
    if (creating) onShowFiles?.("files");
  }, [creating, showAgentFolders, onShowFiles]);
  const showingChanges = Boolean(sourceView && sourceView.view === "changes");
  return (
    <SourcePane
      label={showingChanges ? t`Changes` : paneLabel}
      actions={
        <>
          {sourceView && !search ? (
            <SourceViewToggle
              filesLabel={paneLabel}
              view={sourceView.view}
              onChange={sourceView.onChange}
              count={sourceView.count}
            />
          ) : null}
          {showingChanges && !search ? (
            sourceView?.actions
          ) : (
            <>
              {extraActions}
              {creationActions}
            </>
          )}
        </>
      }
      drop={drop}
      search={
        <SettledSearchField label={t`Find in ${paneLabel}`} value={search} onSettle={setSearch} />
      }
    >
      {search && full ? (
        <FoundEntries
          tree={full}
          scheme={scheme}
          rootPath={input.rootPath}
          search={search}
          activeDocumentId={input.activeDocumentId}
          onOpen={(file) => {
            if (showSpaceNotes && classifyTreeEntry(file.path) === "note") {
              notesEnv?.openNote(file.documentId, { title: file.name });
              return;
            }
            input.onSelectFile(scheme, file, { focus: true });
          }}
          onOpenFolder={(folderId) => {
            setSearch(null);
            onShowFiles?.("files");
            tree.openFolder(folderId);
            tree.focusRow(`folder:${folderId}`);
          }}
        />
      ) : showingChanges ? (
        sourceView?.body
      ) : (
        <ContextTreeBody tree={tree} label={paneLabel} />
      )}
      <ExtractToSpaceDialog
        projectId={input.projectId}
        folder={extractingFolder}
        onClose={() => setExtractingFolder(null)}
      />
    </SourcePane>
  );
}

function FoundEntries({
  tree,
  scheme,
  rootPath,
  search,
  activeDocumentId,
  onOpen,
  onOpenFolder,
}: {
  tree: TreeView;
  scheme: ProjectContextTreeScheme;
  rootPath?: string;
  search: string;
  activeDocumentId: string | null;
  onOpen: (file: TreeFile) => void;
  onOpenFolder: (folderId: string) => void;
}) {
  const scrollElement = useScrollContainer();
  const coarse = useCoarsePointer();
  const prefix = rootPath ? `${rootPath}/` : null;
  const entries = useMemo(() => {
    const found = matchFileSuggestions(
      treeFileSuggestions([{ scheme, tree }]).filter(({ path, kind }) => {
        if (prefix ? !path.startsWith(prefix) : path === "/") return false;
        const relativePath = prefix ? path.slice(prefix.length) : path;
        return kind === "file" ? searchableProsePath(relativePath) : !hiddenEntry(relativePath);
      }),
      search,
    );
    return found.flatMap((match) => {
      const entry = tree.entry(match.entryId);
      return entry ? [{ entry, parent: match.parents.at(-1) }] : [];
    });
  }, [tree, scheme, prefix, search]);

  const virtualizer = useVirtualList({
    count: entries.length,
    getScrollElement: () => scrollElement,
    estimateSize: () => (coarse ? 44 : 28),
    getItemKey: (index) => {
      const item = entries[index];
      if (!item) return index;
      return item.entry.kind === "dir" ? item.entry.entryId : item.entry.documentId;
    },
    overscan: 8,
  });

  if (entries.length === 0)
    return (
      <div className="px-2">
        <ListLine iconSlot>
          <Trans>Nothing matches “{search}”.</Trans>
        </ListLine>
      </div>
    );
  return (
    <div className="px-2">
      <VirtualList
        virtualizer={virtualizer}
        renderItem={(virtualItem) => {
          const item = entries[virtualItem.index];
          if (!item) return null;
          const { entry, parent } = item;
          if (entry.kind === "dir")
            return (
              <ListRow
                icon={Folder}
                title={entry.name}
                suffix={entry.suffix}
                meta={parent}
                onOpen={() => onOpenFolder(entry.entryId)}
              />
            );
          return (
            <ListRow
              icon={fileKindIcon(entry)}
              title={entry.name}
              suffix={entry.suffix}
              meta={parent}
              current={entry.documentId === activeDocumentId}
              onOpen={() => onOpen(entry)}
            />
          );
        }}
      />
    </div>
  );
}
