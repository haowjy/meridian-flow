import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  ASSETS_ROOT,
  ORIGINALS_ROOT,
  PERSONAL_SPACE_ALIAS,
  UNFILED_ROOT,
} from "@meridian/contracts/address";
import { agentsLocationOf, agentsRootOf } from "@meridian/contracts/agents";
import type {
  PersonalMount,
  ProjectContextTreeScheme,
  SpaceMountSummary,
} from "@meridian/contracts/protocol";
import { sourceAddress, UNOWNED_SOURCE_SCHEMES } from "@meridian/contracts/protocol";
import {
  Bot,
  FolderArchive,
  Inbox,
  Link2,
  type LucideIcon,
  MessageSquare,
  Plus,
  Trash2,
} from "lucide-react";
import {
  type ComponentType,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAccountId } from "@/client/account/account-context";
import { deleteNoticeKey } from "@/client/draft-commands/draft-notices";
import {
  type SidebarSection,
  type SourceView as SourceViewMode,
  TREE_TABS,
  useSidebarSection,
  writeSidebarSection,
  writeSourceView,
} from "@/client/project-shell/store";
import { type TreeViewResult, useProjectTreeViews } from "@/client/query/useProjectTree";
import {
  useMountedTreeView,
  useSetPersonalSpaceDetached,
  useSpaceMounts,
} from "@/client/query/useSpaceMounts";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { notifyFailure } from "@/components/app/failure-toast";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { IconButton } from "@/components/ui/icon-button";
import { ListRow } from "@/components/ui/list-row";
import { ListSectionHeader } from "@/components/ui/list-section";
import { role } from "@/components/ui/roles";
import type { RowMenu } from "@/components/ui/row-menu";
import { SettledSearchField } from "@/components/ui/search-field";
import { tabListKeys } from "@/components/ui/tab-keys";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { type TreeFile as ContextFile, withoutHiddenEntries } from "@/core/project-tree/tree-view";
import { DraftNoticeLine, useDraftNotice } from "@/features/draft-review/CommandNotice";
import { DraftSwitcher } from "@/features/draft-review/DraftSwitcher";
import { usePressCommands, type WorkDraftCommands } from "@/features/draft-review/usePressCommands";
import { useWorkDraftMenu } from "@/features/draft-review/work-draft-menu";
import { destinationOf } from "@/features/import/destination";
import { useOptionalImports } from "@/features/import/ImportProvider";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { useFocusSuccession } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import {
  ContextTreeBody,
  ContextTreePanel,
  FoundEntries,
  useContextTree,
} from "../../context/ContextTreePanel";
import { schemeIcon, schemeLabel } from "../../context/context-schemes";
import { dragEntry } from "../../context/entry-drag/entry";
import type { MoveArea } from "../../context/entry-drag/move-plan";
import { EntryList, useEntryList } from "../../context/entry-drag/use-entry-list";
import { useOpenInEditor } from "../../context/open-project-document";
import { useOptionalTreeCreation } from "../../context/TreeCreationProvider";
import { type FilesRoute, useTreeDropTarget } from "../../context/tree-drop/tree-drop";
import { revealPlaced, subscribeTreeReveal, type TreeReveal } from "../../context/tree-reveal";
import { useDeleteContextEntries } from "../../context/use-delete-context-entries";
import { SidebarNotesRow } from "../../note-popout/SidebarNotesRow";
import { useItemLauncher } from "../../review-launch";
import { useChatNavigation } from "../../routing/chat-navigation";
import { useTrashNavigation } from "../../routing/ProjectNavigationContext";
import { useShellTreeVersion } from "../../tree-version";
import { useOptionalMainItem, useShownDraft } from "../../views";
import { AgentsSource } from "./AgentsSource";
import { AttachedSpacesSource, detachSpaceMenuItem } from "./AttachedSpacesSource";
import {
  type ChangesScope,
  useChangesScope,
  useSourceViewState,
  useSpaceChangesView,
} from "./ChangesSource";
import { ChatsBody } from "./ChatsBody";
import { useMountedSpaceChanges, useMountedSpaceTree } from "./mounted-space-tree";
import { type SourceDrop, SourcePane } from "./SourcePane";
import { useSidebarTabs } from "./sidebar-tabs-store";
import { TrashSource } from "./TrashSource";
import { useTrashDrop } from "./trash-drop";
import { useSidebarUndo } from "./use-sidebar-undo";

const TREE_SCHEMES = UNOWNED_SOURCE_SCHEMES;
type TreeKey = (typeof TREE_SCHEMES)[number];
const UNFILED_PATH = `/${UNFILED_ROOT}`;
const ASSETS_PATH = `/${ASSETS_ROOT}`;
const ORIGINALS_PATH = `/${ORIGINALS_ROOT}`;

const FOOT_SOURCES = [
  "agents",
  "assets",
  "unfiled",
  "trash",
] as const satisfies readonly SidebarSection[];

function underPath(root: string, path: string): boolean {
  const normalized = path.startsWith("/") ? path : `/${path}`;
  return normalized === root || normalized.startsWith(`${root}/`);
}

type WriteSources = {
  projectId: string;
  scopeWorkId: string | null;
  chatThreadId: string | null;
  editorWorkId: string | null;
  activeDocumentId: string | null;
  activeMountAlias: string | null;
  onSelectFile: (
    scheme: ProjectContextTreeScheme,
    file: ContextFile,
    options?: { focus?: true },
  ) => void;
  onPicked?: () => void;
  onMountedArea: (nodeId: string, area: MoveArea | null) => void;
  showAgentFolders: boolean;
  closeAgentFolders: () => void;
  catalogs: Record<TreeKey, TreeViewResult>;
  writable: Record<TreeKey, boolean>;
  personal: PersonalMount | undefined;
  personalTree: TreeViewResult;
  personalWritable: boolean;
  changes: ChangesScope;
  changesCommands: WorkDraftCommands;
};

const WriteSourcesContext = createContext<WriteSources | null>(null);

function useWriteSources(): WriteSources {
  const sources = useContext(WriteSourcesContext);
  if (!sources) throw new Error("A source needs SourcesBody");
  return sources;
}

type Source = {
  label: () => string;
  title?: (sources: WriteSources) => string;
  badge?: (sources: WriteSources) => number;
  icon: LucideIcon;
  useDrop: (reveal?: () => void) => SourceDrop;
  Body: ComponentType<{ drop: SourceDrop }>;
};

function useRootDrop(scheme: TreeKey, reveal?: () => void, rootPath?: string): SourceDrop {
  const tree = useWriteSources().catalogs[scheme].tree;
  const folder = rootPath ? (tree?.findFolder(rootPath) ?? null) : null;
  const rootId = tree?.root.entryId ?? null;
  const target = useMemo(
    () => ({
      scheme,
      treeRootId: rootPath && !folder ? `${scheme}:missing` : (rootId ?? `${scheme}:loading`),
      folder,
    }),
    [scheme, rootId, rootPath, folder],
  );
  return useTreeDropTarget(target, { reveal });
}

function treeSource(
  scheme: TreeKey,
  options?: {
    rootPath?: string;
    label?: () => string;
    icon?: LucideIcon;
    badge?: Source["badge"];
    ExtraActions?: ComponentType;
  },
): Source {
  const { rootPath, label, badge, ExtraActions } = options ?? {};
  return {
    label: label ?? (() => schemeLabel(scheme)),
    icon: options?.icon ?? schemeIcon(scheme),
    badge,
    useDrop: (reveal) => useRootDrop(scheme, reveal, rootPath),
    Body: ({ drop }) => {
      const sources = useWriteSources();
      return (
        <ContextTreePanel
          scheme={scheme}
          rootPath={rootPath}
          label={label?.()}
          showAgentFolders={sources.showAgentFolders}
          treeState={sources.catalogs[scheme]}
          writable={sources.writable[scheme]}
          projectId={sources.projectId}
          editorWorkId={sources.editorWorkId}
          activeDocumentId={sources.activeMountAlias !== null ? null : sources.activeDocumentId}
          onSelectFile={sources.onSelectFile}
          onPicked={sources.onPicked}
          drop={drop}
          extraActions={ExtraActions ? <ExtraActions /> : undefined}
        />
      );
    },
  };
}

function SpaceFilesSource({ drop }: { drop: SourceDrop }) {
  const sources = useWriteSources();
  const { projectId, changes, changesCommands, activeDocumentId, activeMountAlias, onPicked } =
    sources;
  const [view, setView] = useSourceViewState(projectId, "space", changes.work);
  const shownDraft = useShownDraft(projectId);
  const listFilter = useMemo(
    () => ({ listId: changes.space?.listId ?? null }),
    [changes.space?.listId],
  );
  const changesView = useSpaceChangesView({
    projectId,
    scope: changes,
    controller: changesCommands,
    listFilter,
    canApply: changes.space?.canApply ?? false,
    canDiscard: changes.space?.canDiscard ?? false,
    enabled: view === "changes",
    isOpen: (file) =>
      file.documentId === activeDocumentId &&
      shownDraft(file.documentId)?.draftId === file.item.draftId,
    onPicked,
  });
  return (
    <ContextTreePanel
      scheme="space"
      showAgentFolders={sources.showAgentFolders}
      treeState={sources.catalogs.space}
      writable={sources.writable.space}
      projectId={projectId}
      editorWorkId={sources.editorWorkId}
      activeDocumentId={activeMountAlias !== null ? null : activeDocumentId}
      onSelectFile={sources.onSelectFile}
      onPicked={onPicked}
      drop={drop}
      sourceView={
        changes.work
          ? { view, onChange: setView, count: changes.spaceCount, ...changesView }
          : undefined
      }
    />
  );
}

function usePersonalRootDrop(reveal?: () => void): SourceDrop {
  const rootId = useWriteSources().personalTree.tree?.root.entryId ?? null;
  const target = useMemo(
    () => ({
      scheme: "space" as const,
      treeRootId: rootId ?? "personal:loading",
      folder: null,
    }),
    [rootId],
  );
  return useTreeDropTarget(target, { reveal });
}

function PersonalSpaceSource({ drop }: { drop: SourceDrop }) {
  const {
    projectId,
    editorWorkId,
    activeDocumentId,
    activeMountAlias,
    personal,
    personalTree,
    personalWritable,
    changes,
    onSelectFile,
    onPicked,
  } = useWriteSources();
  const setPersonalDetached = useSetPersonalSpaceDetached(projectId);
  const [view, setView] = useSourceViewState(projectId, "personal", changes.work);
  const personalMount = personal?.state === "attached" ? personal.mount : null;
  const mounted = useMountedSpaceTree({
    projectId,
    areaKey: "personal",
    mount: personalMount,
    editable: personalWritable,
    changes,
    listScope: changes.personal,
    treeState: personalTree,
  });
  const activePersonalDocumentId =
    activeMountAlias === PERSONAL_SPACE_ALIAS ? activeDocumentId : null;
  const changesView = useMountedSpaceChanges({
    projectId,
    changes,
    listScope: changes.personal,
    mounted,
    canApply: personalWritable,
    activeDocumentId: activePersonalDocumentId,
    onPicked,
    enabled: view === "changes",
  });
  const togglePersonal = useCallback(
    (detached: boolean) => {
      void setPersonalDetached.mutateAsync(detached).catch((error) =>
        notifyFailure({
          key: `personal-mount:${projectId}`,
          title: detached ? t`Couldn't detach` : t`Couldn't attach`,
          detail: error,
        }),
      );
    },
    [projectId, setPersonalDetached],
  );

  const personalMenu = useMemo<RowMenu>(
    () => ({
      groups: [[detachSpaceMenuItem(setPersonalDetached.isPending)]],
      onSelect(id) {
        if (id === "detach") togglePersonal(true);
      },
    }),
    [setPersonalDetached.isPending, togglePersonal],
  );

  if (personal?.state === "detached") {
    return (
      <SourcePane label={t`Your files`}>
        <div className="px-2">
          <ListRow
            icon={Plus}
            title={<Trans>Attach your files</Trans>}
            onOpen={() => togglePersonal(false)}
            dimmed
          />
        </div>
      </SourcePane>
    );
  }

  return (
    <ContextTreePanel
      scheme="space"
      mountAlias={PERSONAL_SPACE_ALIAS}
      label={t`Your files`}
      treeState={mounted.treeState}
      writable={personalWritable}
      projectId={projectId}
      editorWorkId={editorWorkId}
      activeDocumentId={activePersonalDocumentId}
      onSelectFile={onSelectFile}
      onPicked={onPicked}
      drop={drop}
      headerMenu={{ label: t`Your files actions`, menu: personalMenu }}
      sourceView={
        changes.work
          ? { view, onChange: setView, count: changes.personalCount, ...changesView }
          : undefined
      }
    />
  );
}

function UnfiledActions() {
  const { catalogs, writable, projectId } = useWriteSources();
  const trash = useDeleteContextEntries(projectId, "sidebar");
  const shell = useShellTreeVersion();
  const draft = shell?.showing === "draft" ? shell.draftId : undefined;
  const { tree } = catalogs.space;
  const folder = tree?.findFolder(UNFILED_PATH);
  if (!writable.space || !tree || !folder) return null;
  const roots = withoutHiddenEntries(tree, { rootPath: UNFILED_PATH }).children(folder.entryId);
  if (roots.length === 0) return null;
  return (
    <Button
      variant="quiet"
      size="xs"
      onClick={() => trash(roots.map((node) => dragEntry(node, draft)))}
    >
      {t`Trash all`}
    </Button>
  );
}

const ASSETS_ROOTS = [ASSETS_PATH, ORIGINALS_PATH] as const;

function AssetsSource({ drop }: { drop: SourceDrop }) {
  const sources = useWriteSources();
  const space = sources.catalogs.space;
  const activeDocumentId = sources.activeMountAlias !== null ? null : sources.activeDocumentId;
  const [search, setSearch] = useState<string | null>(null);
  const assetsTreeState = useMemo(
    () =>
      space.tree
        ? { ...space, tree: withoutHiddenEntries(space.tree, { rootPath: ASSETS_PATH }) }
        : space,
    [space],
  );
  const originalsTreeState = useMemo(
    () =>
      space.tree
        ? { ...space, tree: withoutHiddenEntries(space.tree, { rootPath: ORIGINALS_PATH }) }
        : space,
    [space],
  );
  const shared = {
    scheme: "space" as const,
    writable: sources.writable.space,
    projectId: sources.projectId,
    editorWorkId: sources.editorWorkId,
    activeDocumentId,
    onSelectFile: sources.onSelectFile,
    onPicked: sources.onPicked,
  };
  const assets = useContextTree({ ...shared, rootPath: ASSETS_PATH, treeState: assetsTreeState });
  const originals = useContextTree({
    ...shared,
    rootPath: ORIGINALS_PATH,
    treeState: originalsTreeState,
  });
  const hasOriginals = Boolean(originals.rootFolder && !originals.empty);

  return (
    <SourcePane
      label={t`Assets`}
      drop={drop}
      search={<SettledSearchField label={t`Find in Assets`} value={search} onSettle={setSearch} />}
    >
      {search && space.tree ? (
        <FoundEntries
          tree={space.tree}
          scheme="space"
          rootPaths={ASSETS_ROOTS}
          search={search}
          activeDocumentId={activeDocumentId}
          onOpen={(file) => sources.onSelectFile("space", file, { focus: true })}
          onOpenFolder={(folderId) => {
            setSearch(null);
            const path = space.tree?.entry(folderId)?.path;
            const target = path && underPath(ORIGINALS_PATH, path) ? originals : assets;
            target.openFolder(folderId);
            target.focusRow(`folder:${folderId}`);
          }}
        />
      ) : (
        <>
          <ContextTreeBody tree={assets} label={t`Assets`} />
          {hasOriginals ? (
            <div className="mt-2">
              <ListSectionHeader level={3} label={t`Originals`} />
              <ContextTreeBody tree={originals} label={t`Originals`} />
            </div>
          ) : null}
        </>
      )}
    </SourcePane>
  );
}

const SOURCES: Record<SidebarSection, Source> = {
  chat: {
    label: () => t`Chats`,
    icon: MessageSquare,
    useDrop: () => IDLE_DROP,
    Body: () => {
      const { projectId, scopeWorkId, chatThreadId, onPicked } = useWriteSources();
      const chat = useChatNavigation();
      const { noWork } = useWorks(projectId);
      return (
        <ChatsBody
          projectId={projectId}
          scopeWorkId={scopeWorkId}
          noWorkId={noWork?.id ?? null}
          currentThreadId={chatThreadId}
          onOpenChat={(threadId) => void chat.openChat(threadId).then(() => onPicked?.())}
          onNewChat={() => void chat.openChatHome().then(() => onPicked?.())}
        />
      );
    },
  },
  space: {
    label: () => schemeLabel("space"),
    icon: schemeIcon("space"),
    badge: ({ changes }) => changes.spaceCount,
    useDrop: (reveal) => useRootDrop("space", reveal),
    Body: SpaceFilesSource,
  },
  attached: {
    label: () => t`Attached spaces`,
    icon: Link2,
    badge: ({ changes }) => changes.attachedCount,
    useDrop: (reveal) => useTreeDropTarget({ revealKey: "attached-tab" }, { reveal }),
    Body: ({ drop }) => {
      const {
        projectId,
        activeDocumentId,
        activeMountAlias,
        changes,
        onSelectFile,
        onPicked,
        onMountedArea,
      } = useWriteSources();
      return (
        <AttachedSpacesSource
          projectId={projectId}
          activeDocumentId={activeDocumentId}
          activeMountAlias={activeMountAlias}
          changes={changes}
          onSelectFile={onSelectFile}
          onPicked={onPicked}
          onMountedArea={onMountedArea}
          drop={drop}
        />
      );
    },
  },
  personal: {
    label: () => t`Your files`,
    icon: schemeIcon("home"),
    badge: ({ changes }) => changes.personalCount,
    useDrop: (reveal) => usePersonalRootDrop(reveal),
    Body: PersonalSpaceSource,
  },
  agents: {
    label: () => t`Agents`,
    icon: Bot,
    useDrop: (reveal) => useRootDrop("space", reveal, `/${agentsRootOf("project").path}`),
    Body: ({ drop }) => {
      const sources = useWriteSources();
      if (sources.showAgentFolders) {
        return (
          <ContextTreePanel
            scheme="home"
            showAgentFolders
            label={`~/${agentsRootOf("user").path}/`}
            treeState={sources.catalogs.home}
            writable={sources.writable.home}
            projectId={sources.projectId}
            editorWorkId={sources.editorWorkId}
            activeDocumentId={sources.activeDocumentId}
            onSelectFile={sources.onSelectFile}
            onPicked={sources.onPicked}
            drop={IDLE_DROP}
            extraActions={
              <Button type="button" variant="quiet" size="xs" onClick={sources.closeAgentFolders}>
                {t`Back to Agents`}
              </Button>
            }
          />
        );
      }
      return (
        <AgentsSource
          projectId={sources.projectId}
          activeDocumentId={sources.activeMountAlias !== null ? null : sources.activeDocumentId}
          onSelectFile={sources.onSelectFile}
          onPicked={sources.onPicked}
          trees={{ agents: sources.catalogs.space, user: sources.catalogs.home }}
          writable={sources.writable.space}
          drop={drop}
        />
      );
    },
  },
  unfiled: treeSource("space", {
    rootPath: UNFILED_PATH,
    label: () => t`Unfiled`,
    icon: Inbox,
    ExtraActions: UnfiledActions,
  }),
  assets: {
    label: () => t`Assets`,
    icon: FolderArchive,
    useDrop: (reveal) => useRootDrop("space", reveal, ASSETS_PATH),
    Body: AssetsSource,
  },
  trash: {
    label: () => t`Trash`,
    icon: Trash2,
    useDrop: () => useTrashDrop(useWriteSources().projectId),
    Body: ({ drop }) => {
      const { projectId, onPicked } = useWriteSources();
      const trash = useTrashNavigation();
      return <TrashSource projectId={projectId} trash={trash} onPicked={onPicked} drop={drop} />;
    },
  },
};

const IDLE_DROP: SourceDrop = { dropProps: {}, dropState: "idle" };

function isTreeKey(key: string): key is TreeKey {
  return (TREE_SCHEMES as readonly string[]).includes(key);
}

function listedInAgents(scheme: TreeKey, path: string): boolean {
  return agentsLocationOf(sourceAddress(scheme, path)) !== null;
}

function sourceShowing(
  scheme: TreeKey,
  path: string,
  shown: SidebarSection,
): SidebarSection | null {
  if (scheme === "space" && underPath(UNFILED_PATH, path)) return "unfiled";
  if (scheme === "space" && (underPath(ASSETS_PATH, path) || underPath(ORIGINALS_PATH, path)))
    return "assets";
  const inAgents = listedInAgents(scheme, path);
  if (scheme === "home") return inAgents ? "agents" : null;
  if (shown === scheme || (shown === "agents" && inAgents)) return shown;
  return inAgents ? "agents" : scheme;
}

export function SourcesBody({
  projectId,
  scopeWorkId,
  editorWorkId,
  chatThreadId,
  contextLive,
  onPicked,
}: Omit<
  WriteSources,
  | "catalogs"
  | "writable"
  | "personal"
  | "personalTree"
  | "personalWritable"
  | "changes"
  | "changesCommands"
  | "activeDocumentId"
  | "activeMountAlias"
  | "onSelectFile"
  | "onMountedArea"
  | "showAgentFolders"
  | "closeAgentFolders"
> & {
  contextLive: boolean;
}) {
  const { personal } = useSpaceMounts(projectId);
  const personalMount = personal?.state === "attached" ? personal.mount : null;
  const showPersonalTab = personal?.state === "attached" || personal?.state === "detached";
  const mainView = useOptionalMainItem();
  const main = mainView?.item;
  const activeDocumentId = main?.kind === "document" ? main.documentId : null;
  const mainDocument = mainView?.document.document ?? null;
  const activeMountAlias =
    mainDocument && mainDocument.kind !== "new" ? (mainDocument.mountAlias ?? null) : null;
  const [mountedAreas, setMountedAreas] = useState<Record<string, MoveArea>>({});
  const onMountedArea = useCallback((nodeId: string, area: MoveArea | null) => {
    setMountedAreas((current) => {
      if (area === null) {
        if (!(nodeId in current)) return current;
        const { [nodeId]: _, ...rest } = current;
        return rest;
      }
      if (current[nodeId] === area) return current;
      return { ...current, [nodeId]: area };
    });
  }, []);
  const accountId = useAccountId();
  const picked = useSidebarSection(accountId, projectId);
  const source = picked === "personal" && !showPersonalTab ? "space" : picked;
  const shownRef = useRef(source);
  shownRef.current = source;
  const [agentFolderSection, setAgentFolderSection] = useState<SidebarSection | null>(null);
  const showAgentFolders = agentFolderSection === source;
  const closeAgentFolders = useCallback(() => setAgentFolderSection(null), []);
  const pickSection = useCallback(
    (
      section: SidebarSection,
      options?: { agentFolders?: true; view?: SourceViewMode; workId?: string },
    ) => {
      setAgentFolderSection(options?.agentFolders ? section : null);
      writeSidebarSection(accountId, projectId, section);
      if (options?.view) {
        writeSourceView(accountId, projectId, section, options.view, options.workId ?? null);
      }
    },
    [accountId, projectId],
  );
  const follow = useCallback(
    (section: SidebarSection) => {
      if (shownRef.current !== section) pickSection(section);
    },
    [pickSection],
  );
  const asked = useSidebarTabs((state) => state.asked);
  const settle = useSidebarTabs((state) => state.settle);
  useEffect(() => {
    if (!asked) return;
    pickSection(asked.source, { view: asked.view, workId: asked.workId });
    settle();
  }, [asked, settle, pickSection]);
  const creating = useOptionalTreeCreation()?.request;
  const creatingScheme = creating && isTreeKey(creating.scheme) ? creating.scheme : null;
  const creatingMountAlias = creating?.mountAlias ?? null;
  const creatingPath = creating?.parentPath ?? "";
  useEffect(() => {
    if (creatingMountAlias === PERSONAL_SPACE_ALIAS && personalMount !== null) {
      follow("personal");
      return;
    }
    if (!creatingScheme) return;
    const next = sourceShowing(creatingScheme, creatingPath, shownRef.current);
    if (next) follow(next);
  }, [creatingMountAlias, creatingScheme, creatingPath, personalMount, follow]);
  const changes = useChangesScope(projectId);
  const tabs = useMemo<readonly SidebarSection[]>(() => {
    const rest = showPersonalTab ? TREE_TABS : TREE_TABS.filter((tab) => tab !== "personal");
    return ["chat", ...rest];
  }, [showPersonalTab]);
  const foot = FOOT_SOURCES;
  const changesDrafts = useMemo(() => changes.drafts.map((draft) => draft.id), [changes.drafts]);
  const changesCommands = usePressCommands({
    projectId,
    work: changes.work,
    drafts: changesDrafts,
    surface: "changes",
    listId: changes.space?.listId ?? null,
  });

  const shell = useShellTreeVersion();
  const version = shell?.version ?? LIVE_VERSION;
  const drafting = shell?.showing === "draft";
  const catalogs = useProjectTreeViews(projectId, TREE_SCHEMES, {
    enabled: contextLive,
    version,
  });
  const personalTree = useMountedTreeView(personalMount, {
    enabled: contextLive && personalMount !== null,
    version,
  });
  const [revealedFolder, setRevealedFolder] = useState<TreeReveal | null>(null);
  useEffect(() => subscribeTreeReveal(setRevealedFolder), []);
  useEffect(() => {
    if (!revealedFolder) return;
    const { folderId, openSidebar, inFiles } = revealedFolder;
    const personal = personalTree.tree;
    if (
      personalMount !== null &&
      personal &&
      (personal.root.entryId === folderId || personal.entry(folderId) !== null)
    ) {
      if (openSidebar) pickSection("personal", { view: "files" });
      else follow("personal");
      setRevealedFolder(null);
      return;
    }
    for (const scheme of TREE_SCHEMES) {
      const tree = catalogs[scheme].tree;
      const path = tree?.root.entryId === folderId ? "" : tree?.entry(folderId)?.path;
      if (path === undefined) continue;
      if (inFiles && listedInAgents(scheme, path) && (scheme === "home" || scheme === "space")) {
        pickSection(scheme === "home" ? "agents" : "space", { agentFolders: true, view: "files" });
      } else {
        const next = sourceShowing(scheme, path, shownRef.current);
        if (next) {
          if (openSidebar) pickSection(next, { view: "files" });
          else follow(next);
        }
      }
      setRevealedFolder(null);
      return;
    }
  }, [revealedFolder, catalogs, personalTree.tree, personalMount, follow, pickSection]);
  const personalRef = useMemo(
    () =>
      personalMount ? ({ kind: "project", projectId: personalMount.targetSpaceId } as const) : null,
    [personalMount?.targetSpaceId],
  );
  const undo = useSidebarUndo(projectId, version, personalRef);
  const body = useRef<HTMLDivElement>(null);
  useFocusSuccession(body, true, (container) => container);
  const { openDraftFile } = useItemLauncher({ to: "main", clearPageVersion: true });
  const openDocument = useOpenInEditor(projectId);
  const selectFile = useCallback<WriteSources["onSelectFile"]>(
    (scheme, file, options) => {
      const draft = scheme === "space" && drafting && shell ? shell.draftOf(file.documentId) : null;
      if (draft && shell) {
        openDraftFile(draft, shell.draftId);
        onPicked?.();
        return;
      }
      void openDocument({
        documentId: file.documentId,
        known: { scheme, file, workId: editorWorkId },
        workId: editorWorkId ?? undefined,
        to: "main",
        clearPageVersion: true,
        ...options,
      }).then((result) => {
        if (result.kind === "committed") onPicked?.();
      });
    },
    [drafting, shell, editorWorkId, openDocument, openDraftFile, onPicked],
  );
  const { canEditSpace } = useSpaceRole(projectId);
  const ended = version.ended !== undefined;
  const personalWritable = !ended;
  const writable = useMemo(
    () =>
      Object.fromEntries(
        TREE_SCHEMES.map((scheme) => [scheme, scheme === "home" || (canEditSpace && !ended)]),
      ) as Record<TreeKey, boolean>,
    [canEditSpace, ended],
  );
  const areas = useMemo<MoveArea[]>(
    () => [
      ...TREE_SCHEMES.flatMap((scheme) => {
        const tree = catalogs[scheme].tree;
        return tree
          ? [
              {
                scheme,
                owner: { workId: editorWorkId },
                tree,
                writable: writable[scheme],
                ...(scheme === "space" && drafting && shell
                  ? {
                      view: {
                        kind: "draft" as const,
                        draft: shell.draftId,
                      },
                    }
                  : {}),
              },
            ]
          : [];
      }),
      ...(personalMount && personalTree.tree
        ? [
            {
              scheme: "space" as const,
              mountAlias: personalMount.alias,
              name: personalMount.targetName,
              owner: { workId: null },
              tree: personalTree.tree,
              writable: personalWritable,
              ...(personalWritable && drafting && shell
                ? {
                    view: {
                      kind: "draft" as const,
                      draft: shell.draftId,
                    },
                  }
                : {}),
            },
          ]
        : []),
      ...Object.values(mountedAreas),
    ],
    [
      catalogs,
      personalMount,
      personalTree.tree,
      personalWritable,
      editorWorkId,
      writable,
      drafting,
      shell,
      mountedAreas,
    ],
  );
  const list = useEntryList({ projectId, areas });
  const dropImport = useOptionalImports()?.drop;
  const spaceRootId = catalogs.space.tree?.root.entryId;
  const files = useMemo<FilesRoute>(
    () => ({
      verdict: (target) => {
        if (!canEditSpace || target.treeRootId !== spaceRootId) return null;
        const destination = destinationOf(target.scheme, target.folder);
        return destination ? { kind: "accept", label: t`Import into ${destination.name}` } : null;
      },
      drop: (target, items) => {
        if (!canEditSpace || target.treeRootId !== spaceRootId) return;
        const destination = destinationOf(target.scheme, target.folder);
        if (!destination || !dropImport) return;
        dropImport(destination, items);
        revealPlaced(target.folder?.entryId ?? target.treeRootId, [], null);
      },
    }),
    [canEditSpace, dropImport, spaceRootId],
  );
  const value = useMemo<WriteSources>(
    () => ({
      projectId,
      scopeWorkId,
      chatThreadId,
      editorWorkId,
      activeDocumentId,
      activeMountAlias,
      onSelectFile: selectFile,
      onPicked,
      onMountedArea,
      showAgentFolders,
      closeAgentFolders,
      catalogs,
      writable,
      personal,
      personalTree,
      personalWritable,
      changes,
      changesCommands,
    }),
    [
      projectId,
      scopeWorkId,
      chatThreadId,
      editorWorkId,
      activeDocumentId,
      activeMountAlias,
      selectFile,
      onPicked,
      onMountedArea,
      showAgentFolders,
      closeAgentFolders,
      catalogs,
      writable,
      personal,
      personalTree,
      personalWritable,
      changes,
      changesCommands,
    ],
  );

  return (
    <WriteSourcesContext.Provider value={value}>
      <EntryList list={list} files={files}>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: hears Ctrl+Z from anywhere inside; a click on its blank space or a heading focuses it (tabIndex -1), so the sidebar's Undo needs no row focused. */}
        <div
          ref={body}
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col outline-none"
          onKeyDown={(event) => {
            if (source === "personal") {
              if (personalTree.tree && undo.handles(event)) undo.press("personal");
              return;
            }
            const treeScheme =
              source === "agents" && showAgentFolders
                ? "home"
                : source === "unfiled" || source === "assets" || source === "agents"
                  ? "space"
                  : isTreeKey(source)
                    ? source
                    : null;
            const root = treeScheme ? catalogs[treeScheme].tree?.root.entryId : undefined;
            if (root && undo.handles(event))
              undo.press(treeScheme === "home" ? "account" : "project");
          }}
        >
          <SourceTabs projectId={projectId} tabs={tabs} source={source} onSelect={pickSection} />
          <div className="flex min-h-0 flex-1 flex-col">
            <SourceView key={source} source={source} />
          </div>
          <SidebarNotesRow projectId={projectId} />
          <div className="flex shrink-0 items-center gap-1 border-t border-border-subtle px-2 py-1">
            {foot.map((key) => (
              <FootSource
                key={key}
                source={key}
                current={key === source}
                onSelect={() => pickSection(key)}
              />
            ))}
          </div>
        </div>
      </EntryList>
    </WriteSourcesContext.Provider>
  );
}

function SourceView({ source }: { source: SidebarSection }) {
  const { projectId } = useWriteSources();
  const notice = useDraftNotice(deleteNoticeKey(projectId));
  const { useDrop, Body } = SOURCES[source];
  const drop = useDrop();
  return (
    <>
      <Body drop={drop} />
      {notice?.surface.kind === "sidebar" && notice.surface.section === source ? (
        <DraftNoticeLine notice={notice} className="shrink-0 border-t border-border-subtle" />
      ) : null}
    </>
  );
}

function SourceTabs({
  projectId,
  tabs,
  source,
  onSelect,
}: {
  projectId: string;
  tabs: readonly SidebarSection[];
  source: SidebarSection;
  onSelect: (key: SidebarSection) => void;
}) {
  const keys = tabListKeys(tabs, source, onSelect);
  const tab = (key: SidebarSection) => (
    <SourceTab
      key={key}
      source={key}
      active={key === source}
      tabIndex={keys.tabIndex(key)}
      onSelect={() => onSelect(key)}
    />
  );
  return (
    <div className="flex shrink-0 items-center gap-1 px-2 py-1 coarse:px-1">
      <div
        role="tablist"
        aria-label={t`Sidebar sections`}
        onKeyDown={keys.onKeyDown}
        className="-my-1 -ml-1 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto py-1 pl-1 coarse:gap-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tab("chat")}
        <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
        {tabs.filter((key) => key !== "chat").map(tab)}
      </div>
      <TreeVersionChip projectId={projectId} />
    </div>
  );
}

function TreeVersionChip({ projectId }: { projectId: string }) {
  const shell = useShellTreeVersion();
  const touch = useCoarsePointer();
  const menu = useWorkDraftMenu(
    projectId,
    shell,
    shell?.showing === "draft" ? shell.draftId : null,
  );
  if (!shell?.offered) return null;
  return (
    <DraftSwitcher
      label={t`Sidebar draft`}
      showing={shell.showing}
      currentDraftName={menu?.currentName}
      drafts={
        menu?.drafts ?? [
          {
            key: shell.draftId,
            name: <WorkIdentity work={shell.work} unavailableLabel={t`This chat`} />,
            current: shell.showing === "draft",
            scope: true,
            onSelect: () => shell.show("draft"),
          },
        ]
      }
      onShowLive={() => shell.show("live")}
      onNewDraft={menu?.onNewDraft}
      onDeleteDraft={menu?.onDeleteDraft}
      touch={touch}
    />
  );
}

function FootSource({
  source,
  current,
  onSelect,
}: {
  source: (typeof FOOT_SOURCES)[number];
  current: boolean;
  onSelect: () => void;
}) {
  const { label, icon: Icon, useDrop } = SOURCES[source];
  const { catalogs } = useWriteSources();
  const tree = catalogs.space.tree;
  const count =
    source === "unfiled" && tree
      ? withoutHiddenEntries(tree, { rootPath: UNFILED_PATH })
          .files()
          .filter(({ path }) => underPath(UNFILED_PATH, path)).length
      : 0;
  const drop = useDrop(onSelect);
  const name = label();
  const ariaLabel = count > 0 ? `${name} (${count})` : name;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-current={current ? "page" : undefined}
          aria-label={ariaLabel}
          onClick={onSelect}
          {...drop.dropProps}
          className={cn(
            "focus-ring flex h-7 min-w-0 flex-1 items-center justify-center gap-1 rounded-md px-1.5 text-xs transition-colors coarse:h-11",
            drop.dropState === "over"
              ? role.dropTarget
              : current
                ? cn(role.selected, "font-medium text-foreground")
                : cn(role.secondary, role.hover, "hover:text-foreground"),
          )}
        >
          <Icon className="size-4 shrink-0" aria-hidden />
          {count > 0 ? (
            <span className="shrink-0 tabular-nums text-muted-foreground">{count}</span>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{ariaLabel}</TooltipContent>
    </Tooltip>
  );
}

const TAB_BUTTON =
  "focus-ring grid size-6 shrink-0 place-items-center rounded-md transition-colors coarse:h-11 coarse:w-9";

function SourceTab({
  source,
  active,
  tabIndex,
  onSelect,
}: {
  source: SidebarSection;
  active: boolean;
  tabIndex: number;
  onSelect: () => void;
}) {
  const { label, title, badge, icon: Icon, useDrop } = SOURCES[source];
  const sources = useWriteSources();
  const name = title?.(sources) ?? label();
  const count = badge?.(sources) ?? 0;
  const drop = useDrop(onSelect);
  const self = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (active) self.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          ref={self}
          type="button"
          role="tab"
          data-tab-value={source}
          tabIndex={tabIndex}
          aria-selected={active}
          aria-label={count > 0 ? t`${name}, ${count} to review` : name}
          onClick={onSelect}
          {...drop.dropProps}
          className={cn(
            TAB_BUTTON,
            "relative",
            drop.dropState === "over"
              ? role.dropTarget
              : active
                ? role.selected
                : cn(role.secondary, role.hover, "hover:text-foreground"),
          )}
        >
          <Icon className="pointer-events-none size-4" aria-hidden />
          {count > 0 ? (
            <Chip kind="badge" aria-hidden className="-top-1 -right-1 pointer-events-none absolute">
              {count}
            </Chip>
          ) : null}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{name}</TooltipContent>
    </Tooltip>
  );
}
