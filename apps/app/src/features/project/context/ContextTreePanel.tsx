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
import type { TreeViewResult } from "@/client/query/useProjectTree";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { SettledSearchField } from "@/components/ui/search-field";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import type { TreeDirectory, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { withoutHiddenEntries } from "@/core/project-tree/tree-view";
import { owningFolderOfPath } from "@/features/editor/surfaces/link/link-location";
import { destinationOf, isImportScheme } from "@/features/import/destination";
import { type PickKind, useOptionalImports } from "@/features/import/ImportProvider";
import { canPickFolders } from "@/features/import/SelectionPicker";
import { rowId, rowKind } from "@/features/import/tree-rows";
import { useImportedTree } from "@/features/import/use-imported-tree";
import { useCreateDocNote } from "../note-popout/create-doc-note";
import { useResolvedNoteLinks } from "../note-popout/note-links";
import { useOpenCreatedDocument } from "../review-launch";
import { type SourceDrop, SourcePane } from "../shell/sidebar/SourcePane";
import { useShellTreeVersion } from "../tree-version";
import { TreeChildren, type TreeEnv, TreeEnvProvider, type TreeNotesEnv } from "./ContextTreeRows";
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
import { revealPlaced, subscribeTreeReveal, type TreeReveal } from "./tree-reveal";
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
  const changed = shell?.showing === "live" && shell.offered ? shell.changed : null;
  const activeLocationPath =
    (activeDocumentId && tree?.findDocument(activeDocumentId)?.path) || null;
  const [pendingOpen, setPendingOpen] = useState<{ id: string; live: boolean } | null>(null);
  const openWhenListed = useCallback((id: string, options?: { live?: true }) => {
    setPendingOpen({ id, live: options?.live === true });
  }, []);
  const [createdFolder, setCreatedFolder] = useState<string | null>(null);
  const [place, setPlace] = useState<{ folderPath: string; activePath: string | null } | null>(
    null,
  );
  const revealed = useRef<string | null>(null);

  const revealPath = useCallback(
    (path: string) => {
      if (!tree) return;
      const segments = path.split("/").filter(Boolean);
      if (segments.length === 0) return;
      setExpandedEntryIds((current) => {
        const next = { ...current };
        for (let at = 1; at < segments.length; at += 1) {
          const folder = tree.findFolder(segments.slice(0, at).join("/"));
          if (folder) next[folder.entryId] = true;
        }
        const entry = tree.findPath(path);
        if (entry?.kind === "dir") next[entry.entryId] = true;
        return next;
      });
    },
    [tree, setExpandedEntryIds],
  );

  const openFolder = useCallback(
    (folderId: string) => {
      const entry = tree?.entry(folderId);
      if (entry?.kind !== "dir") return;
      revealPath(entry.path);
    },
    [tree, revealPath],
  );

  const onReveal = useRef<(event: TreeReveal) => void>(() => undefined);
  onReveal.current = ({ folderId, openSidebar }) => {
    if (tree?.entry(folderId)?.kind !== "dir") return;
    openFolder(folderId);
    if (openSidebar) requestAnimationFrame(() => focusRow(`folder:${folderId}`));
  };
  useEffect(() => subscribeTreeReveal((event) => onReveal.current(event)), []);

  useEffect(() => {
    if (!activeLocationPath) {
      revealed.current = null;
      return;
    }
    if (revealed.current === activeLocationPath) return;
    revealed.current = activeLocationPath;
    revealPath(parentContextEntryPath(activeLocationPath));
  }, [activeLocationPath, tree, revealPath]);

  const creatingParent = creating?.parentPath;
  useEffect(() => {
    if (creatingParent !== undefined) revealPath(creatingParent);
  }, [creatingParent, revealPath]);

  const requestCreate = useCallback(
    (kind: ContextCreateKind, parentPath: string) =>
      requestTreeCreate({ scheme, kind, parentPath, ...(mountAlias ? { mountAlias } : {}) }),
    [requestTreeCreate, scheme, mountAlias],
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
  };
}

export function ContextTreeBody({
  tree,
  emptyLine = <Trans>No files yet.</Trans>,
}: {
  tree: ContextTree;
  emptyLine?: ReactNode;
}) {
  const { env, rootFolder, rootPath } = tree;
  const creatingAtMissingRoot =
    rootPath !== "" && !rootFolder && tree.creating?.parentPath === rootPath;
  return (
    <>
      {env && tree.tree && (rootPath === "" || rootFolder || creatingAtMissingRoot) ? (
        <TreeEnvProvider value={env}>
          <div className="px-2">
            <TreeChildren
              parentId={
                rootFolder?.entryId ?? (creatingAtMissingRoot ? "" : tree.tree.root.entryId)
              }
              parentPath={rootPath}
              depth={0}
              parent={
                rootFolder
                  ? {
                      entryId: rootFolder.entryId,
                      path: rootFolder.path,
                      uri: rootFolder.uri,
                      name: rootFolder.name,
                    }
                  : null
              }
            />
          </div>
        </TreeEnvProvider>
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

export function ContextTreePanel({
  drop,
  label,
  extraActions,
  beforeTree,
  showAgentFolders = false,
  ...input
}: Omit<
  ContextTreeInput,
  "meta" | "folderEnd" | "crossedOut" | "editCopy" | "notes" | "onExtractToSpace"
> & {
  drop: SourceDrop;
  label?: string;
  extraActions?: ReactNode;
  beforeTree?: ReactNode;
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
        requestAnimationFrame(() => focusRow(`file:${file.entryId}`));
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
  useEffect(() => {
    if (creating || showAgentFolders) setSearch(null);
  }, [creating, showAgentFolders]);
  return (
    <SourcePane
      label={paneLabel}
      actions={
        <>
          {extraActions}
          {creationActions}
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
            tree.openFolder(folderId);
            focusRow(`folder:${folderId}`);
          }}
        />
      ) : (
        <>
          {beforeTree}
          <ContextTreeBody tree={tree} />
        </>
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
  const prefix = rootPath ? `${rootPath}/` : null;
  const found = matchFileSuggestions(
    treeFileSuggestions([{ scheme, tree }]).filter(({ path, kind }) => {
      if (prefix ? !path.startsWith(prefix) : path === "/") return false;
      const relativePath = prefix ? path.slice(prefix.length) : path;
      return kind === "file" ? searchableProsePath(relativePath) : !hiddenEntry(relativePath);
    }),
    search,
  );
  if (found.length === 0)
    return (
      <div className="px-2">
        <ListLine iconSlot>
          <Trans>Nothing matches “{search}”.</Trans>
        </ListLine>
      </div>
    );
  return (
    <div className="px-2">
      {found.map((match) => {
        const entry = tree.entry(match.entryId);
        if (!entry) return null;
        if (entry.kind === "dir")
          return (
            <ListRow
              key={entry.entryId}
              icon={Folder}
              title={entry.name}
              suffix={entry.suffix}
              meta={match.parents.at(-1)}
              onOpen={() => onOpenFolder(entry.entryId)}
            />
          );
        return (
          <ListRow
            key={entry.documentId}
            icon={fileKindIcon(entry)}
            title={entry.name}
            suffix={entry.suffix}
            meta={match.parents.at(-1)}
            current={entry.documentId === activeDocumentId}
            onOpen={() => onOpen(entry)}
          />
        );
      })}
    </div>
  );
}

function focusRow(key: string) {
  requestAnimationFrame(() => {
    const row = document.querySelector<HTMLElement>(`[data-entry-key="${CSS.escape(key)}"]`);
    row?.scrollIntoView({ block: "start" });
    row?.focus({ preventScroll: true });
  });
}
