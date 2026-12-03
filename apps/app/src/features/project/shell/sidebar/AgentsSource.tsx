import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type AgentFileStatus,
  type AgentFiles,
  type AgentPackageStatus,
  type AgentsLevel,
  type AgentsLocation,
  agentsLocationOf,
} from "@meridian/contracts/agents";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { sourceAddress } from "@meridian/contracts/protocol";
import { BookOpen, Bot, Download, FilePlus, FolderPlus, Plus } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import type { TreeViewResult } from "@/client/query/useProjectTree";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import {
  contentInset,
  ICON_SLOT_PX,
  ListLine,
  ListRow,
  ListRowField,
} from "@/components/ui/list-row";
import { ListSectionHeader } from "@/components/ui/list-section";
import { LabelNote } from "@/components/ui/marks";
import { useInlineEdit } from "@/components/ui/use-inline-edit";
import { makeFolders, type TreeActions } from "@/core/project-tree/tree-actions";
import type { TreeDirectory, TreeEntry, TreeFile, TreeView } from "@/core/project-tree/tree-view";
import { agentFileAt } from "@/features/agents/AgentFileState";
import { editCopyOf, expandDeleteOf, isRemovedImport } from "@/features/agents/agent-entry-actions";
import { writeFirstAgentText, writeFirstText } from "@/features/agents/agent-file-template";
import { openAgentImport } from "@/features/agents/agent-import-store";
import { BuiltinAgentFileDialog } from "@/features/agents/BuiltinAgentFileDialog";
import { PackageSave } from "@/features/agents/PackageSave";
import {
  importName,
  type PackageRef,
  packageFolderOf,
  statusOf,
  usePackageSaves,
} from "@/features/agents/package-save";
import { type ContextTree, ContextTreeBody, useContextTree } from "../../context/ContextTreePanel";
import { validateContextEntryName } from "../../context/context-entry-name";
import { EntryNameField } from "../../context/EntryNameField";
import { dragEntry } from "../../context/entry-drag/entry";
import { useEntryActions } from "../../context/entry-drag/entry-actions";
import { useCopyEntries } from "../../context/entry-drag/execute-copy";
import type { ReadyCopy } from "../../context/entry-drag/move-plan";
import { type SourceDrop, SourcePane } from "./SourcePane";

type NewKind = "agent" | "skill";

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
  const actions = useEntryActions(projectId);
  const registry = useDocumentSessionRegistry();
  const copyEntries = useCopyEntries(projectId);
  const markOf = useCallback(
    (scheme: ProjectContextTreeScheme) => (file: TreeFile) => {
      const mark = levelFileMark(files, scheme, file.path);
      return mark ? (
        <span className={mark.gone ? "text-destructive" : "text-muted-foreground"}>
          {mark.word}
        </span>
      ) : null;
    },
    [files],
  );
  const crossedOutOf = useCallback(
    (scheme: ProjectContextTreeScheme) => (file: TreeFile) =>
      Boolean(levelFileMark(files, scheme, file.path)?.gone),
    [files],
  );
  // The tree projects Undo before the files query can report the restored package.
  const packages = files?.packages.filter((pkg) => {
    if (!isRemovedImport(pkg)) return true;
    const tree = (pkg.level === "project" ? trees.agents : trees.user).tree;
    const folder = tree?.findFolder(`/.agents/${pkg.folder}`);
    return (
      !folder || !tree?.descendants(folder.entryId).some((id) => tree.entry(id)?.kind === "file")
    );
  });
  const folderEndOf = useCallback(
    (scheme: ProjectContextTreeScheme) => (dir: TreeDirectory, open: boolean) => {
      const at = agentsLocationOf(sourceAddress(scheme, dir.path));
      if (!at) return null;
      const pkg = /^packages\/[^/]+$/.test(at.path)
        ? { level: at.level, folder: `${at.path}/` }
        : null;
      const status = pkg ? statusOf(packages, pkg) : undefined;
      const inside = open ? 0 : unavailableInside(files, at);
      const save = writable && pkg && saves.shows(pkg, status) ? pkg : null;
      if (!inside && !save) return null;
      return (
        <span className="flex min-w-0 shrink-0 items-center gap-1">
          {inside > 0 && !save ? <UnavailableCount count={inside} /> : null}
          {save ? <PackageSave projectId={projectId} pkg={save} status={status} /> : null}
        </span>
      );
    },
    [projectId, files, packages, writable, saves.revision],
  );
  const editCopy =
    (scheme: "space" | "home", sourceTree: TreeView | null) => (entry: TreeEntry) => {
      const projectTree = trees.agents.tree;
      if (!writable || !sourceTree || !projectTree) return null;
      const target = editCopyOf(sourceTree, projectTree, scheme, entry);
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
            if (copied === false) throw new Error("Copy did not place the Agent files");
            const file = copied.find(
              ({ kind, copiedFrom }) => kind === "file" && copiedFrom === target.openFromId,
            );
            if (!file) throw new Error("Copy did not place the Agent file");
            project.openWhenListed(file.id, { live: true });
          })
          .catch((detail) => {
            notifyFailure({ key: "agent-edit-copy", title: t`Couldn't copy`, detail });
          });
      };
    };
  const shared = { writable, projectId, editorWorkId, activeDocumentId, onSelectFile, onPicked };
  const project = useContextTree({
    ...shared,
    scheme: "space",
    rootPath: "/.agents",
    treeState: trees.agents,
    meta: markOf("space"),
    crossedOut: crossedOutOf("space"),
    folderEnd: folderEndOf("space"),
    editCopy: editCopy("space", trees.agents.tree),
    expandDelete: (entries) => expandDeleteOf(packages, trees.agents.tree, "project", entries),
  });
  const user = useContextTree({
    ...shared,
    scheme: "home",
    treeState: trees.user,
    rootPath: "/.agents",
    meta: markOf("home"),
    crossedOut: crossedOutOf("home"),
    folderEnd: folderEndOf("home"),
    editCopy: editCopy("home", trees.user.tree),
    expandDelete: (entries) => expandDeleteOf(packages, trees.user.tree, "user", entries),
  });
  const [builtin, setBuiltin] = useState<AgentFileStatus | null>(null);
  const handleEditBuiltinCopy = useCallback(
    (file: AgentFileStatus, text: string) => {
      setBuiltin(null);
      const projectTree = trees.agents.tree;
      if (!writable || !projectTree) return;
      const fileSpec =
        file.kind === "agent"
          ? { folders: ["agents"], leaf: `${file.slug}.md` }
          : { folders: ["skills", file.slug], leaf: "SKILL.md" };
      const existing = projectTree.findPath(
        ["/.agents", ...fileSpec.folders, fileSpec.leaf].join("/"),
      );
      if (existing?.kind === "file") {
        onSelectFile("space", existing, { focus: true });
        onPicked?.();
        return;
      }
      const made = makeLevelFile(actions.project, projectTree, "/.agents", fileSpec);
      void writeFirstText(registry, projectId, made.node, text);
      project.openWhenListed(made.node);
    },
    [
      writable,
      trees.agents.tree,
      actions.project,
      registry,
      projectId,
      project.openWhenListed,
      onSelectFile,
      onPicked,
    ],
  );
  const builtins = (files?.files ?? []).filter((file) => file.level === "builtin");
  const changed = (packages ?? []).filter((item) => item.state !== "saved");
  return (
    <SourcePane
      label={t`Agents`}
      drop={drop}
      notice={project.notices.header ?? user.notices.header}
      actions={
        writable && changed.length >= 2 ? (
          <Button
            type="button"
            variant="quiet"
            size="meta"
            className="text-jade-text"
            onClick={() => void saves.save(changed)}
          >
            <Trans>Save all</Trans>
          </Button>
        ) : undefined
      }
    >
      <LevelSection
        level="project"
        tree={project}
        writable={writable}
        projectId={projectId}
        packages={packages}
      />
      <LevelSection
        level="user"
        tree={user}
        writable={writable}
        projectId={projectId}
        packages={packages}
      />
      <ListSectionHeader label={t`Built-in`} />
      <div className="px-2">
        {files === null ? (
          <ListLine iconSlot status>
            <Trans>Loading Agents…</Trans>
          </ListLine>
        ) : (
          builtins.map((file) => (
            <ListRow
              key={file.path}
              icon={file.kind === "agent" ? Bot : BookOpen}
              title={file.slug}
              meta={file.hiddenBy ? t`Hidden` : undefined}
              onOpen={() => setBuiltin(file)}
            />
          ))
        )}
      </div>
      <BuiltinAgentFileDialog
        file={builtin}
        onClose={() => setBuiltin(null)}
        onEditCopy={writable && trees.agents.tree ? handleEditBuiltinCopy : undefined}
      />
    </SourcePane>
  );
}

function levelFileMark(
  files: AgentFiles | null,
  scheme: ProjectContextTreeScheme,
  treePath: string,
): { word: string; gone: boolean } | null {
  const at = agentsLocationOf(sourceAddress(scheme, treePath));
  if (!at || !files) return null;
  const folder = packageFolderOf(at.path);
  const status = statusOf(files.packages, { level: at.level, folder });
  const verdict = agentFileAt(files.files, scheme, treePath);
  if (
    status?.changes.some((change) => change.path === at.path && change.change !== "deleted") ||
    status?.findings.some(
      (finding) => finding.severity === "error" && folder + finding.file === at.path,
    )
  ) {
    return { word: t`Unsaved`, gone: false };
  }
  if (verdict?.unavailableReasons.length) return { word: t`Unavailable`, gone: true };
  return verdict?.hiddenBy ? { word: t`Hidden`, gone: false } : null;
}

function unavailableInside(files: AgentFiles | null, at: AgentsLocation): number {
  const prefix = at.path ? `${at.path}/` : "";
  return (
    files?.files.filter(
      (file) =>
        file.level === at.level &&
        file.path.startsWith(prefix) &&
        !file.change &&
        file.unavailableReasons.length,
    ).length ?? 0
  );
}

function UnavailableCount({ count }: { count: number }) {
  return (
    <LabelNote className="shrink-0 px-1">
      {plural(count, { one: "# unavailable", other: "# unavailable" })}
    </LabelNote>
  );
}

function LevelSection({
  level,
  tree,
  writable,
  projectId,
  packages,
}: {
  level: AgentsLevel;
  tree: ContextTree;
  writable: boolean;
  projectId: string;
  packages: readonly AgentPackageStatus[] | undefined;
}) {
  const own = { level, folder: "" };
  const [naming, setNaming] = useState<NewKind | null>(null);
  // An item that opens a name field keeps focus there: the menu must not hand it back on close.
  const fieldOpened = useRef(false);
  const label = level === "project" ? t`Space` : t`Yours`;
  const address = level === "project" ? ".agents/" : "~/.agents/";
  const menu =
    writable && tree.creates ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton size="sm" label={t`New in ${address}`}>
            <Plus aria-hidden />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-44"
          onCloseAutoFocus={(event) => {
            if (fieldOpened.current) event.preventDefault();
            fieldOpened.current = false;
          }}
        >
          <DropdownMenuItem
            onSelect={() => {
              fieldOpened.current = true;
              setNaming("agent");
            }}
          >
            <Bot className="size-4" aria-hidden />
            <Trans>New Agent</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              fieldOpened.current = true;
              setNaming("skill");
            }}
          >
            <BookOpen className="size-4" aria-hidden />
            <Trans>New skill</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              fieldOpened.current = true;
              openAgentImport(projectId, level);
            }}
          >
            <Download className="size-4" aria-hidden />
            <Trans>Import</Trans>
          </DropdownMenuItem>
          {tree.rootPath === "" || tree.rootFolder ? (
            <>
              <DropdownMenuItem
                onSelect={() => {
                  fieldOpened.current = true;
                  tree.requestCreate("file", tree.here);
                }}
              >
                <FilePlus className="size-4" aria-hidden />
                <Trans>New file</Trans>
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() => {
                  fieldOpened.current = true;
                  tree.requestCreate("folder", tree.here);
                }}
              >
                <FolderPlus className="size-4" aria-hidden />
                <Trans>New folder</Trans>
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;
  const state = writable ? (
    <PackageSave projectId={projectId} pkg={own} status={statusOf(packages, own)} />
  ) : null;
  const removed: PackageRef[] = (packages ?? [])
    .filter((item) => item.level === level && isRemovedImport(item))
    .map(({ folder }) => ({ level, folder }));
  return (
    <section aria-label={label} className="pb-1">
      <ListSectionHeader
        label={label}
        title={address}
        actions={
          state || menu ? (
            <>
              {state}
              {menu}
            </>
          ) : undefined
        }
      />
      {removed.length > 0 ? (
        <div className="px-2">
          {removed.map((pkg) => {
            const name = importName(pkg.folder);
            const pkgStatus = statusOf(packages, pkg);
            const requiredBy = pkgStatus?.import?.requiredBy ?? [];
            return (
              <div
                key={pkg.folder}
                className="flex min-h-7 items-center gap-2 pr-1.5 text-xs text-muted-foreground"
                style={{ paddingLeft: contentInset(0) + ICON_SLOT_PX }}
                data-removed-package={name}
              >
                <span className="min-w-0 flex-1">
                  {pkgStatus?.state === "removed" ? (
                    <Trans>{name} was removed. Save to stop using it.</Trans>
                  ) : (
                    <Trans>{name} was removed.</Trans>
                  )}
                  {requiredBy.length > 0 ? (
                    <span className="block text-warning-ink">
                      <Trans>Required by {requiredBy.join(", ")}</Trans>
                    </span>
                  ) : null}
                </span>
                {writable ? (
                  <PackageSave projectId={projectId} pkg={pkg} status={pkgStatus} />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      {naming && tree.tree ? (
        <div className="px-2">
          <NewLevelFileRow
            kind={naming}
            level={level}
            tree={tree}
            view={tree.tree}
            onDone={() => setNaming(null)}
          />
        </div>
      ) : null}
      <ContextTreeBody
        tree={tree}
        emptyLine={
          level === "project" ? (
            <Trans>No Agents or skills in this space yet.</Trans>
          ) : (
            <Trans>None of your own yet. Yours show in every space.</Trans>
          )
        }
      />
    </section>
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
  tree,
  view,
  onDone,
}: {
  kind: NewKind;
  level: AgentsLevel;
  tree: ContextTree;
  view: TreeView;
  onDone: () => void;
}) {
  const projectId = tree.env?.projectId ?? "";
  const actions = useEntryActions(projectId);
  const registry = useDocumentSessionRegistry();
  const list = level === "user" ? actions.account : actions.project;
  const form = useInlineEdit({
    initial: "",
    validate: (draft) => {
      const name = draft.trim();
      if (!name) return null;
      const named = validateContextEntryName(name, "folder");
      if (named?.level === "error") return named;
      const { folders, leaf } = newFilePath(kind, name);
      return view.findPath([tree.rootPath, ...folders, leaf].join("/"))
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
      const made = makeLevelFile(list, view, tree.rootPath, newFilePath(kind, name));
      const file = newFilePath(kind, name);
      void writeFirstAgentText(
        registry,
        projectId,
        made.node,
        [...file.folders, file.leaf].join("/"),
      );
      tree.openWhenListed(made.node);
      onDone();
    },
    onCancel: onDone,
  });
  const label = kind === "agent" ? t`Agent name` : t`Skill name`;
  return (
    <ListRowField icon={kind === "agent" ? Bot : BookOpen}>
      <EntryNameField form={form} label={label} placeholder={label} />
    </ListRowField>
  );
}

function makeLevelFile(
  list: TreeActions,
  view: TreeView,
  rootPath: string,
  at: { folders: string[]; leaf: string },
): { node: string } {
  const parentId = makeFolders(view, list, [rootPath, ...at.folders].join("/"));
  return list.create({ parentId, kind: "document", name: at.leaf, filetype: "source" });
}
