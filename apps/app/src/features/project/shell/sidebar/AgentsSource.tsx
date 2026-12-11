import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type AgentFileStatus, type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import {
  AlertTriangle,
  BookOpen,
  Bot,
  ChevronDown,
  CircleX,
  Copy,
  Download,
  FileDiff,
  FileText,
  FolderOpen,
  Info,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import { useAgentFiles, useSavedAgentFile } from "@/client/query/useAgentFiles";
import type { TreeViewResult } from "@/client/query/useProjectTree";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow, ListRowField } from "@/components/ui/list-row";
import type { RowMenu, RowMenuEntry } from "@/components/ui/row-menu";
import { SearchField } from "@/components/ui/search-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useInlineEdit } from "@/components/ui/use-inline-edit";
import type { TreeActions } from "@/core/project-tree/tree-actions";
import type { TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { editCopyOf, isRemovedImport } from "@/features/agents/agent-entry-actions";
import { makeLevelFile } from "@/features/agents/agent-file-document";
import { writeFirstAgentText, writeFirstText } from "@/features/agents/agent-file-template";
import { openAgentImport } from "@/features/agents/agent-import-store";
import {
  buildFlatAgentRows,
  type FlatAgentRow,
  hiddenBySentence,
} from "@/features/agents/agents-flat-list";
import { BuiltinAgentFileDialog } from "@/features/agents/BuiltinAgentFileDialog";
import {
  PackageDetailsDialog,
  type PackageDetailsTarget,
} from "@/features/agents/PackageDetailsDialog";
import { PackageSave } from "@/features/agents/PackageSave";
import {
  type PackageRef,
  packageImportOf,
  packageTitleOf,
  statusOf,
  usePackageSaves,
} from "@/features/agents/package-save";
import { SavedDiffDialog } from "@/features/agents/SavedDiffDialog";
import { useTakeUpstreamFile } from "@/features/agents/take-upstream-file";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { parentContextEntryPath, validateContextEntryName } from "../../context/context-entry-name";
import { EntryNameField } from "../../context/EntryNameField";
import { startSkillDrag } from "../../context/entry-drag/drag-session";
import { dragEntry } from "../../context/entry-drag/entry";
import { useEntryActions } from "../../context/entry-drag/entry-actions";
import { useCopyEntries } from "../../context/entry-drag/execute-copy";
import type { ReadyCopy } from "../../context/entry-drag/move-plan";
import { revealFolderInSidebar } from "../../context/tree-reveal";
import { useDeleteContextEntries } from "../../context/use-delete-context-entries";
import { type SourceDrop, SourcePane } from "./SourcePane";

type NewKind = "agent" | "skill";
type FilterKind = "agent" | "skill";

type CreationRequest = {
  kind: NewKind;
  level: AgentsLevel;
};

export function AgentsSource({
  projectId,
  editorWorkId,
  activeDocumentId,
  onSelectFile,
  onPicked,
  trees,
  writable,
  drop,
}: {
  projectId: string;
  editorWorkId: string | null;
  activeDocumentId: string | null;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: TreeFile,
    options?: { focus?: true },
  ) => void;
  onPicked?: () => void;
  trees: { agents: TreeViewResult; user: TreeViewResult };
  writable: boolean;
  drop: SourceDrop;
}) {
  const files = useAgentFiles(projectId);
  const saves = usePackageSaves(projectId);
  const settings = useSettingsNavigation();
  const deleteEntries = useDeleteContextEntries(projectId);
  const entryActions = useEntryActions(projectId);
  const registry = useDocumentSessionRegistry();
  const copyEntries = useCopyEntries(projectId);
  const takeUpstream = useTakeUpstreamFile(projectId);

  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<FilterKind>("agent");
  const [creating, setCreating] = useState<CreationRequest | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [builtin, setBuiltin] = useState<AgentFileStatus | null>(null);
  const [builtinCopy, setBuiltinCopy] = useState<AgentFileStatus | null>(null);
  const builtinCopyText = useSavedAgentFile(
    builtinCopy ? { level: "builtin", path: builtinCopy.path, saveId: null } : null,
  );
  const [detailsTarget, setDetailsTarget] = useState<PackageDetailsTarget | null>(null);
  const [upstreamDiff, setUpstreamDiff] = useState<{
    pkg: PackageRef;
    path: string;
    documentId: string | null;
    commit: string | null;
  } | null>(null);
  const [pendingOpen, setPendingOpen] = useState<{ level: AgentsLevel; nodeId: string } | null>(
    null,
  );
  // Opening an inline input from a dropdown menu must not let the menu steal focus back on close.
  const fieldOpened = useRef(false);

  const projectTree = trees.agents.tree;
  const userTree = trees.user.tree;
  const packages = useMemo(
    () =>
      files?.packages.filter((pkg) => {
        if (!isRemovedImport(pkg)) return true;
        const tree = pkg.level === "project" ? projectTree : userTree;
        const folder = tree?.findFolder(`/${agentsRootOf(pkg.level).path}/${pkg.folder}`);
        return (
          !folder ||
          !tree?.descendants(folder.entryId).some((id) => tree.entry(id)?.kind === "file")
        );
      }),
    [files, projectTree, userTree],
  );

  const treeFor = useCallback(
    (level: AgentsLevel) => (level === "project" ? projectTree : userTree),
    [projectTree, userTree],
  );

  useEffect(() => {
    if (!pendingOpen) return;
    const tree = treeFor(pendingOpen.level);
    const entry = tree?.entry(pendingOpen.nodeId);
    if (entry?.kind !== "file") return;
    const { scheme } = agentsRootOf(pendingOpen.level);
    onSelectFile(scheme, entry, { focus: true });
    onPicked?.();
    setPendingOpen(null);
  }, [pendingOpen, treeFor, onSelectFile, onPicked]);

  const allRows = useMemo(
    () => buildFlatAgentRows({ files, projectTree, userTree }),
    [files, projectTree, userTree],
  );

  const agentCount = useMemo(() => allRows.filter((row) => row.kind === "agent").length, [allRows]);
  const skillCount = useMemo(() => allRows.filter((row) => row.kind === "skill").length, [allRows]);

  const trimmedSearch = search.trim().toLowerCase();
  const visibleRows = useMemo(
    () =>
      allRows.filter((row) => {
        if (row.kind !== filter) return false;
        if (!trimmedSearch) return true;
        return (
          row.slug.toLowerCase().includes(trimmedSearch) ||
          row.path.toLowerCase().includes(trimmedSearch) ||
          row.packageTitle.toLowerCase().includes(trimmedSearch)
        );
      }),
    [allRows, filter, trimmedSearch],
  );

  const dirtyPackages = useMemo(
    () => (packages ?? []).filter((item) => item.state !== "saved"),
    [packages],
  );

  const removedPackages = useMemo(() => (packages ?? []).filter(isRemovedImport), [packages]);

  const activeFeedbackPackages = useMemo(() => {
    const removedKeys = new Set(removedPackages.map((item) => `${item.level}|${item.folder}`));
    return (packages ?? []).filter((item) => {
      if (removedKeys.has(`${item.level}|${item.folder}`)) return false;
      return saves.wordOf(item, item) !== null;
    });
  }, [packages, removedPackages, saves]);

  const openFolderAt = useCallback(
    (level: AgentsLevel, relativePath?: string) => {
      const tree = treeFor(level);
      if (!tree) return;
      const root = agentsRootOf(level);
      const rootPath = `/${root.path}`;
      const fullPath = relativePath ? `${rootPath}/${relativePath.replace(/\/+$/, "")}` : rootPath;
      const direct = tree.findFolder(fullPath);
      if (direct) {
        revealFolderInSidebar(direct.entryId, { inFiles: true });
        return;
      }
    },
    [treeFor],
  );

  const openRow = useCallback(
    (row: FlatAgentRow) => {
      if (row.level === "builtin") {
        if (row.fileStatus) setBuiltin(row.fileStatus);
        return;
      }
      if (row.treeFile && row.scheme) {
        onSelectFile(row.scheme, row.treeFile, { focus: true });
        onPicked?.();
      }
    },
    [onSelectFile, onPicked],
  );

  const deleteRow = useCallback(
    (row: FlatAgentRow) => {
      if (row.level === "builtin" || !row.treeFile) return;
      const tree = treeFor(row.level);
      if (row.kind === "skill" && tree) {
        const skillFolder = tree.findFolder(parentContextEntryPath(row.treeFile.path));
        if (skillFolder) {
          deleteEntries([dragEntry(skillFolder)]);
          return;
        }
      }
      deleteEntries([dragEntry(row.treeFile)]);
    },
    [treeFor, deleteEntries],
  );

  const editCopy = useCallback(
    (row: FlatAgentRow) => {
      if (!writable || !projectTree) return null;
      if (row.level === "builtin") return () => setBuiltinCopy(row.fileStatus);
      const sourceTree = treeFor(row.level);
      const { treeFile, scheme } = row;
      if (!sourceTree || !treeFile || (scheme !== "space" && scheme !== "home")) return null;
      const target = editCopyOf(sourceTree, projectTree, scheme, treeFile);
      if (!target) return null;
      return () => {
        if (target.kind === "open") {
          if (target.file) {
            onSelectFile("space", target.file, { focus: true });
            onPicked?.();
          } else {
            notifyFailure({ key: "agent-edit-copy", title: t`Couldn't open` });
          }
          return;
        }
        const { ref, name, view } = dragEntry(target.sourceEntry);
        const plan: ReadyCopy = {
          kind: "ready",
          destinationName: target.destinationName,
          scheme: "space",
          area: {
            scheme: "space",
            owner: { workId: editorWorkId },
            tree: projectTree,
            writable: true,
          },
          into: target.into,
          createFolders: target.createFolders,
          copies: [
            {
              entry: ref,
              name,
              view,
              place: { scheme, owner: { workId: editorWorkId }, path: target.sourceEntry.path },
            },
          ],
        };
        void copyEntries(plan)
          .then((copied) => {
            if (copied === undefined) return;
            const file =
              copied === false
                ? undefined
                : copied.find(
                    ({ kind, copiedFrom }) => kind === "file" && copiedFrom === target.openFromId,
                  );
            if (!file) throw new Error("Copy did not place the Agent file");
            setPendingOpen({ level: "project", nodeId: file.id });
          })
          .catch((detail) => {
            notifyFailure({ key: "agent-edit-copy", title: t`Couldn't copy`, detail });
          });
      };
    },
    [writable, projectTree, treeFor, editorWorkId, onSelectFile, onPicked, copyEntries],
  );

  const copyBuiltin = useCallback(
    (file: AgentFileStatus, text: string) => {
      setBuiltin(null);
      if (!writable || !projectTree) return;
      const at = newFilePath(file.kind, file.slug);
      const rootPath = `/${agentsRootOf("project").path}`;
      const existing = projectTree.findPath([rootPath, ...at.folders, at.leaf].join("/"));
      if (existing?.kind === "file") {
        onSelectFile("space", existing, { focus: true });
        onPicked?.();
        return;
      }
      const made = makeLevelFile(entryActions.project, projectTree, rootPath, at);
      void writeFirstText(registry, projectId, made.node, text);
      setPendingOpen({ level: "project", nodeId: made.node });
    },
    [writable, projectTree, onSelectFile, onPicked, entryActions.project, registry, projectId],
  );
  useEffect(() => {
    if (!builtinCopy) return;
    if (builtinCopyText.isError) {
      setBuiltinCopy(null);
      notifyFailure({
        key: "agent-edit-copy",
        title: t`Couldn't copy`,
        detail: builtinCopyText.error,
      });
    } else if (builtinCopyText.data !== undefined) {
      setBuiltinCopy(null);
      copyBuiltin(builtinCopy, builtinCopyText.data);
    }
  }, [
    builtinCopy,
    builtinCopyText.data,
    builtinCopyText.error,
    builtinCopyText.isError,
    copyBuiltin,
  ]);

  const menuForRow = useCallback(
    (row: FlatAgentRow): RowMenu => {
      const primary: RowMenuEntry[] = [{ id: "open", label: <Trans>Open</Trans>, icon: FileText }];
      if (row.treeFile) {
        primary.push({
          id: "open-folder",
          label: <Trans>Open folder</Trans>,
          icon: FolderOpen,
        });
      }
      primary.push({
        id: "package-details",
        label: <Trans>Package details</Trans>,
        icon: Info,
      });

      const copy = editCopy(row);
      if (copy) primary.push({ id: "edit-copy", label: <Trans>Edit a copy</Trans>, icon: Copy });
      const groups: RowMenuEntry[][] = [primary];
      if (row.level !== "builtin" && row.fileStatus?.upstream === "edited") {
        const upstreamGroup: RowMenuEntry[] = [
          {
            id: "compare-upstream",
            label: <Trans>Compare with upstream</Trans>,
            icon: FileDiff,
          },
        ];
        if (writable) {
          const taking = takeUpstream.isPending(row.level, row.path);
          upstreamGroup.push({
            id: "take-upstream",
            label: taking ? <Trans>Taking…</Trans> : <Trans>Take upstream's</Trans>,
            icon: RotateCcw,
            disabled: taking,
          });
        }
        groups.push(upstreamGroup);
      }
      if (writable && row.level !== "builtin" && row.treeFile) {
        groups.push([
          { id: "rename", label: <Trans>Rename</Trans>, icon: Pencil },
          { id: "delete", label: <Trans>Delete</Trans>, icon: Trash2, destructive: true },
        ]);
      }

      return {
        groups,
        onSelect: (id) => {
          if (id === "open") {
            openRow(row);
          } else if (id === "open-folder" && row.treeFile) {
            revealFolderInSidebar(row.treeFile.parentId, { inFiles: true });
          } else if (id === "edit-copy") {
            copy?.();
          } else if (id === "compare-upstream" && row.level !== "builtin") {
            setUpstreamDiff({
              pkg: { level: row.level, folder: row.folder },
              path: row.path,
              documentId: row.treeFile?.documentId ?? null,
              commit: row.pkgStatus?.import?.commit ?? null,
            });
          } else if (id === "take-upstream" && row.level !== "builtin") {
            void takeUpstream.take({ level: row.level, path: row.path });
          } else if (id === "package-details") {
            setDetailsTarget(
              row.level === "builtin"
                ? { kind: "builtin", path: row.path }
                : {
                    kind: "package",
                    pkg: { level: row.level, folder: row.folder },
                    itemPath: row.path,
                  },
            );
          } else if (id === "rename") {
            setRenamingKey(row.key);
          } else if (id === "delete") {
            deleteRow(row);
          }
        },
      };
    },
    [writable, openRow, deleteRow, editCopy, takeUpstream],
  );

  const detailsStatus =
    detailsTarget?.kind === "package" ? statusOf(packages, detailsTarget.pkg) : undefined;

  const startCreating = (kind: NewKind, level: AgentsLevel) => {
    fieldOpened.current = true;
    setFilter(kind);
    setCreating({ kind, level });
  };

  const isLoading = files === null && projectTree === null && userTree === null;

  const headerActions = writable ? (
    <>
      {dirtyPackages.length > 0 ? (
        <span className="inline-flex items-center">
          <Button
            type="button"
            variant="quiet"
            size="meta"
            className="text-jade-text"
            onClick={() => void saves.save(dirtyPackages)}
          >
            {dirtyPackages.length >= 2 ? (
              <Trans>Save all ({dirtyPackages.length})</Trans>
            ) : (
              <Trans>Save</Trans>
            )}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton size="sm" label={t`Packages with changes to save`}>
                <ChevronDown aria-hidden className="size-3.5" />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              {dirtyPackages.map((pkg) => {
                const title = packageTitleOf(pkg);
                const count = pkg.changes.length;
                return (
                  <DropdownMenuItem
                    key={`${pkg.level}|${pkg.folder}`}
                    className="flex items-center justify-between gap-2"
                    onSelect={() =>
                      setDetailsTarget({
                        kind: "package",
                        pkg: { level: pkg.level, folder: pkg.folder },
                      })
                    }
                  >
                    <span className="min-w-0 flex-1 truncate">{title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                      {pkg.state === "removed"
                        ? t`Removed`
                        : count > 0
                          ? plural(count, { one: "# change", other: "# changes" })
                          : t`Unsaved`}
                    </span>
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      ) : null}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton size="sm" label={t`New Agent or skill`}>
            <Plus aria-hidden />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-56"
          onCloseAutoFocus={(event) => {
            if (fieldOpened.current) event.preventDefault();
            fieldOpened.current = false;
          }}
        >
          <DropdownMenuItem
            disabled={!projectTree}
            onSelect={() => startCreating("agent", "project")}
          >
            <Bot className="size-4" aria-hidden />
            <Trans>New Agent in this project</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!userTree} onSelect={() => startCreating("agent", "user")}>
            <Bot className="size-4" aria-hidden />
            <Trans>New Agent in all projects</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!projectTree}
            onSelect={() => startCreating("skill", "project")}
          >
            <BookOpen className="size-4" aria-hidden />
            <Trans>New skill in this project</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem disabled={!userTree} onSelect={() => startCreating("skill", "user")}>
            <BookOpen className="size-4" aria-hidden />
            <Trans>New skill in all projects</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              fieldOpened.current = true;
              openAgentImport(projectId, "project");
            }}
          >
            <Download className="size-4" aria-hidden />
            <Trans>Import from GitHub</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!projectTree?.findFolder(agentsRootOf("project").path)}
            onSelect={() => openFolderAt("project")}
          >
            <FolderOpen className="size-4" aria-hidden />
            <Trans>Open project folder</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!userTree?.findFolder(agentsRootOf("user").path)}
            onSelect={() => openFolderAt("user")}
          >
            <FolderOpen className="size-4" aria-hidden />
            <Trans>Open all-projects folder</Trans>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  ) : undefined;

  const beforeList = (
    <div className="flex flex-col gap-1.5 px-2 pb-1.5">
      <SearchField
        value={search}
        onChange={setSearch}
        label={t`Search Agents and skills`}
        className="bg-card"
      />
      <fieldset
        aria-label={t`Filter by type`}
        className="m-0 flex items-center gap-1 rounded-md border-0 bg-ink-fill p-0.5"
      >
        {(
          [
            { id: "agent", label: t`Agents`, count: agentCount },
            { id: "skill", label: t`Skills`, count: skillCount },
          ] as const
        ).map((pill) => {
          const active = filter === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(pill.id)}
              className={cn(
                "focus-ring flex h-6 flex-1 items-center justify-center gap-1 rounded-sm px-1.5 text-xs font-medium transition-colors",
                active
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
              )}
            >
              <span>{pill.label}</span>
              <span className="text-[11px] font-normal text-muted-foreground tabular-nums">
                {pill.count}
              </span>
            </button>
          );
        })}
      </fieldset>
    </div>
  );

  const footer = (
    <>
      {removedPackages.length > 0 ? (
        <div className="flex flex-col gap-1.5 border-t border-border-subtle bg-warning-tint/60 px-2.5 py-2">
          {removedPackages.map((pkg) => {
            const title = packageTitleOf(pkg);
            const requiredBy = packageImportOf(pkg)?.requiredBy;
            return (
              <div
                key={`${pkg.level}|${pkg.folder}`}
                className="flex items-center justify-between gap-2 text-xs"
                data-removed-package={title}
              >
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-foreground">
                    <Trans>Removed: {title}</Trans>
                  </div>
                  <div className="truncate text-[11px] text-muted-foreground">
                    {requiredBy?.length ? (
                      t`Required by ${requiredBy.join(", ")}`
                    ) : pkg.state === "removed" ? (
                      <Trans>Save to stop using it</Trans>
                    ) : (
                      <Trans>Removed</Trans>
                    )}
                  </div>
                </div>
                {writable ? <PackageSave projectId={projectId} pkg={pkg} status={pkg} /> : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {writable && activeFeedbackPackages.length > 0 ? (
        <div className="flex flex-col gap-1 border-t border-border-subtle bg-chrome px-2.5 py-1.5">
          {activeFeedbackPackages.map((pkg) => (
            <div
              key={`${pkg.level}|${pkg.folder}`}
              className="flex items-center justify-between gap-2 text-xs"
            >
              <span className="min-w-0 flex-1 truncate text-muted-foreground">
                {packageTitleOf(pkg)}
              </span>
              <PackageSave projectId={projectId} pkg={pkg} status={pkg} />
            </div>
          ))}
        </div>
      ) : null}

      <div className="border-t border-border-subtle px-3 py-2">
        <button
          type="button"
          onClick={() => settings.open("connections")}
          className="focus-ring group/mcp w-full rounded-sm text-left text-[11px] leading-snug text-muted-foreground"
        >
          <Trans>
            MCP servers live in{" "}
            <span className="font-medium text-foreground group-hover/mcp:text-jade-text group-hover/mcp:underline">
              Settings → Connections
            </span>
          </Trans>
        </button>
      </div>
    </>
  );

  return (
    <SourcePane
      label={t`Agents`}
      drop={drop}
      actions={headerActions}
      beforeList={beforeList}
      footer={footer}
    >
      <div className="px-2">
        {creating && treeFor(creating.level) ? (
          <NewLevelFileRow
            kind={creating.kind}
            level={creating.level}
            projectId={projectId}
            view={treeFor(creating.level) as TreeView}
            onCreated={(nodeId) => {
              setPendingOpen({ level: creating.level, nodeId });
              setCreating(null);
            }}
            onDone={() => setCreating(null)}
          />
        ) : null}

        {isLoading ? (
          <ListLine iconSlot status>
            <Trans>Loading Agents…</Trans>
          </ListLine>
        ) : visibleRows.length === 0 ? (
          trimmedSearch ? (
            <ListLine>
              <Trans>No Agents or skills match "{search.trim()}".</Trans>
            </ListLine>
          ) : filter === "agent" ? (
            <ListLine>
              <Trans>No Agents yet.</Trans>
            </ListLine>
          ) : (
            <ListLine>
              <Trans>No skills yet.</Trans>
            </ListLine>
          )
        ) : (
          visibleRows.map((row) =>
            renamingKey === row.key && row.level !== "builtin" && row.treeFile ? (
              <RenameFlatRow
                key={row.key}
                row={row}
                level={row.level}
                file={row.treeFile}
                view={treeFor(row.level)}
                actions={row.level === "user" ? entryActions.account : entryActions.project}
                onDone={() => setRenamingKey(null)}
              />
            ) : (
              <FlatAgentListRow
                key={row.key}
                row={row}
                current={row.treeFile ? row.treeFile.documentId === activeDocumentId : false}
                menu={menuForRow(row)}
                onOpen={() => openRow(row)}
              />
            ),
          )
        )}
      </div>

      <BuiltinAgentFileDialog
        file={builtin}
        onClose={() => setBuiltin(null)}
        onEditCopy={writable && projectTree ? copyBuiltin : undefined}
      />
      <PackageDetailsDialog
        projectId={projectId}
        target={detailsTarget}
        status={detailsStatus}
        writable={writable}
        onOpenFolder={
          detailsTarget?.kind === "package"
            ? () =>
                openFolderAt(
                  detailsTarget.pkg.level,
                  detailsTarget.itemPath
                    ? parentContextEntryPath(detailsTarget.itemPath)
                    : detailsTarget.pkg.folder,
                )
            : undefined
        }
        onClose={() => setDetailsTarget(null)}
      />
      {upstreamDiff ? (
        <SavedDiffDialog
          projectId={projectId}
          pkg={upstreamDiff.pkg}
          saveId={null}
          change={{ path: upstreamDiff.path, change: "changed" }}
          documentId={upstreamDiff.documentId}
          compareWith="upstream"
          upstreamCommit={upstreamDiff.commit}
          onClose={() => setUpstreamDiff(null)}
        />
      ) : null}
    </SourcePane>
  );
}

function FlatAgentListRow({
  row,
  current,
  menu,
  onOpen,
}: {
  row: FlatAgentRow;
  current: boolean;
  menu: RowMenu;
  onOpen: () => void;
}) {
  const phone = usePhoneShell();
  const canDragSkill = row.kind === "skill" && row.state !== "unavailable" && phone === false;
  const hiddenHint =
    row.state === "hidden" && row.hiddenBy ? hiddenBySentence(row.slug, row.hiddenBy) : undefined;
  const marks = <RowMarks row={row} />;
  const hasMarks = row.unsaved || row.state === "last-good-error" || row.state === "unavailable";
  const content = (
    <ListRow
      icon={row.kind === "agent" ? Bot : BookOpen}
      title={row.slug}
      meta={row.collisionLabel ?? undefined}
      current={current}
      crossedOut={row.state === "unavailable"}
      trailing={hasMarks ? marks : undefined}
      revealActions
      menu={menu}
      onOpen={onOpen}
      controlProps={hiddenHint ? { title: hiddenHint } : undefined}
      frameProps={{
        "data-agent-row": row.slug,
        "data-agent-state": row.state,
        ...(canDragSkill
          ? {
              draggable: true,
              onDragStart: (event) => startSkillDrag(event, { slug: row.slug }),
            }
          : {}),
      }}
    />
  );

  if (row.state === "hidden") {
    return <div className="text-muted-foreground opacity-75">{content}</div>;
  }
  return content;
}

function RowMarks({ row }: { row: FlatAgentRow }) {
  const errorTooltip =
    row.kind === "skill"
      ? t`Fix these errors and save to use this skill`
      : t`Fix these errors and save to use this Agent`;
  const lastGoodTooltip = t`Your latest edit has errors; chats use the saved version`;
  const unsavedTooltip = t`Changes to save`;

  return (
    <span className="flex shrink-0 items-center gap-1">
      {row.state === "last-good-error" ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              role="img"
              aria-label={lastGoodTooltip}
              className="pointer-events-auto inline-flex items-center text-warning"
            >
              <AlertTriangle aria-hidden className="size-3" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="right">{lastGoodTooltip}</TooltipContent>
        </Tooltip>
      ) : null}
      {row.state === "unavailable" ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              role="img"
              aria-label={errorTooltip}
              className="pointer-events-auto inline-flex items-center text-destructive"
            >
              <CircleX aria-hidden className="size-3" />
            </span>
          </TooltipTrigger>
          <TooltipContent side="right">{errorTooltip}</TooltipContent>
        </Tooltip>
      ) : null}
      {row.unsaved ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              role="img"
              aria-label={unsavedTooltip}
              className="pointer-events-auto inline-block size-1.5 rounded-full bg-primary"
            />
          </TooltipTrigger>
          <TooltipContent side="right">{unsavedTooltip}</TooltipContent>
        </Tooltip>
      ) : null}
    </span>
  );
}

function newFilePath(kind: NewKind, name: string): { folders: string[]; leaf: string } {
  return kind === "agent"
    ? { folders: ["agents"], leaf: `${name}.md` }
    : { folders: ["skills", name], leaf: "SKILL.md" };
}

function NewLevelFileRow({
  kind,
  level,
  projectId,
  view,
  onCreated,
  onDone,
}: {
  kind: NewKind;
  level: AgentsLevel;
  projectId: string;
  view: TreeView;
  onCreated: (nodeId: string) => void;
  onDone: () => void;
}) {
  const actions = useEntryActions(projectId);
  const registry = useDocumentSessionRegistry();
  const list = level === "user" ? actions.account : actions.project;
  const rootPath = `/${agentsRootOf(level).path}`;
  const form = useInlineEdit({
    initial: "",
    validate: (draft) => {
      const name = draft.trim();
      if (!name) return null;
      const named = validateContextEntryName(name, "folder");
      if (named?.level === "error") return named;
      const { folders, leaf } = newFilePath(kind, name);
      return view.findPath([rootPath, ...folders, leaf].join("/"))
        ? {
            level: "error",
            message:
              kind === "agent"
                ? t`An Agent named ${name} is already here.`
                : t`A skill named ${name} is already here.`,
          }
        : null;
    },
    onCommit: (typed) => {
      const name = typed.trim();
      const file = newFilePath(kind, name);
      const made = makeLevelFile(list, view, rootPath, file);
      void writeFirstAgentText(
        registry,
        projectId,
        made.node,
        [...file.folders, file.leaf].join("/"),
      );
      onCreated(made.node);
    },
    onCancel: onDone,
  });
  const label =
    kind === "agent"
      ? level === "project"
        ? t`Agent name (this project)`
        : t`Agent name (all projects)`
      : level === "project"
        ? t`Skill name (this project)`
        : t`Skill name (all projects)`;
  return (
    <ListRowField icon={kind === "agent" ? Bot : BookOpen}>
      <EntryNameField form={form} label={label} placeholder={label} />
    </ListRowField>
  );
}

function RenameFlatRow({
  row,
  file,
  view,
  actions,
  onDone,
}: {
  row: FlatAgentRow;
  level: AgentsLevel;
  file: TreeFile;
  view: TreeView | null;
  actions: TreeActions;
  onDone: () => void;
}) {
  const isSkill = row.kind === "skill";
  const targetDir = isSkill && view ? view.findFolder(parentContextEntryPath(file.path)) : null;
  const targetId = targetDir ? targetDir.entryId : file.entryId;
  const parentPath = parentContextEntryPath(targetDir ? targetDir.path : file.path);

  const form = useInlineEdit({
    initial: row.slug,
    validate: (draft) => {
      const name = draft.trim();
      if (!name || name === row.slug) return null;
      const named = validateContextEntryName(name, "folder");
      if (named?.level === "error") return named;
      const nextName = isSkill ? name : `${name}.md`;
      const siblingPath = parentPath ? `${parentPath}/${nextName}` : `/${nextName}`;
      return view?.findPath(siblingPath)
        ? {
            level: "error",
            message: isSkill
              ? t`A skill named ${name} is already here.`
              : t`An Agent named ${name} is already here.`,
          }
        : null;
    },
    onCommit: (typed) => {
      const name = typed.trim();
      if (name && name !== row.slug) {
        actions.rename(targetId, isSkill ? name : `${name}.md`);
      }
      onDone();
    },
    onCancel: onDone,
  });

  const label = isSkill ? t`Rename skill` : t`Rename Agent`;
  return (
    <ListRowField icon={isSkill ? BookOpen : Bot}>
      <EntryNameField form={form} label={label} placeholder={label} />
    </ListRowField>
  );
}
