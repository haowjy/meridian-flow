import { t } from "@lingui/core/macro";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import { agentsLocationOf, agentsRootOf } from "@meridian/contracts/agents";
import type { ProjectContextTreeScheme, SpaceMountSummary } from "@meridian/contracts/protocol";
import { sourceAddress, UNOWNED_SOURCE_SCHEMES } from "@meridian/contracts/protocol";
import { Bot, Inbox, Link2, type LucideIcon, MessageSquare, Trash2 } from "lucide-react";
import {
  type ComponentProps,
  type ComponentType,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import {
  scratchListOf,
  type TreeViewResult,
  useProjectTreeViews,
} from "@/client/query/useProjectTree";
import { useMountedTreeView, useSpaceMounts } from "@/client/query/useSpaceMounts";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { useWorkState } from "@/client/query/work-state";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { ListRow } from "@/components/ui/list-row";
import { role } from "@/components/ui/roles";
import { tabListKeys } from "@/components/ui/tab-keys";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import type { TreeFile as ContextFile } from "@/core/project-tree/tree-view";
import { expandDeleteOf } from "@/features/agents/agent-entry-actions";
import { DraftSwitcher } from "@/features/draft-review/DraftSwitcher";
import { usePressCommands, type WorkDraftCommands } from "@/features/draft-review/usePressCommands";
import { useWorkDraftMenu } from "@/features/draft-review/work-draft-menu";
import { destinationOf } from "@/features/import/destination";
import { useOptionalImports } from "@/features/import/ImportProvider";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { useFocusSuccession } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import { ContextTreePanel } from "../../context/ContextTreePanel";
import { schemeIcon, schemeLabel } from "../../context/context-schemes";
import { dragEntry } from "../../context/entry-drag/entry";
import type { MoveArea } from "../../context/entry-drag/move-plan";
import { EntryList, useEntryList } from "../../context/entry-drag/use-entry-list";
import { useOptionalTreeCreation } from "../../context/TreeCreationProvider";
import { DropRegion } from "../../context/tree-drop/DropRegion";
import { type FilesRoute, useTreeDropTarget } from "../../context/tree-drop/tree-drop";
import { revealPlaced, subscribeTreeReveal, type TreeReveal } from "../../context/tree-reveal";
import { useDeleteContextEntries } from "../../context/use-delete-context-entries";
import { useScopeScratchSource } from "../../context/use-scratch-trees";
import { useItemLauncher } from "../../review-launch";
import { useChatNavigation } from "../../routing/chat-navigation";
import { useTrashNavigation } from "../../routing/ProjectNavigationContext";
import { useShellTreeVersion } from "../../tree-version";
import { useOptionalMainItem, useShownDraft } from "../../views";
import { AgentsSource } from "./AgentsSource";
import { AttachedSpacesSource } from "./AttachedSpacesSource";
import { type ChangesScope, ChangesSource, useChangesScope } from "./ChangesSource";
import { ChatsBody } from "./ChatsBody";
import { MountedSpaceChanges, useMountedSpaceTree } from "./mounted-space-tree";
import type { SourceDrop } from "./SourcePane";
import { TREE_TABS, type TreeTab, useSidebarTabs } from "./sidebar-tabs-store";
import { TrashSource } from "./TrashSource";
import { useTrashDrop } from "./trash-drop";
import { useSidebarUndo } from "./use-sidebar-undo";

const TREE_SCHEMES = [...UNOWNED_SOURCE_SCHEMES, "scratch"] as const;
type TreeKey = (typeof TREE_SCHEMES)[number];
const UNFILED_PATH = "/.meridian/unfiled";

type SourceKey = "chat" | TreeTab | "scratch" | "unfiled" | "trash";
type PickedSource = { key: SourceKey; showAgentFolders?: true };
const FOOT_SOURCES = ["scratch", "unfiled", "trash"] as const satisfies readonly SourceKey[];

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
  personalMount: SpaceMountSummary | null;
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
    icon?: LucideIcon;
    badge?: Source["badge"];
    ExtraActions?: ComponentType;
    BeforeTree?: ComponentType;
  },
): Source {
  const { rootPath, badge, ExtraActions, BeforeTree } = options ?? {};
  return {
    label: () => (rootPath ? t`Unfiled` : schemeLabel(scheme)),
    icon: options?.icon ?? schemeIcon(scheme),
    badge,
    useDrop: (reveal) => useRootDrop(scheme, reveal, rootPath),
    Body: ({ drop }) => {
      const sources = useWriteSources();
      const Panel =
        scheme === "space" && sources.showAgentFolders ? RevealedAgentTree : ContextTreePanel;
      return (
        <Panel
          scheme={scheme}
          rootPath={rootPath}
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
          beforeTree={BeforeTree ? <BeforeTree /> : undefined}
        />
      );
    },
  };
}

function RevealedAgentTree(props: ComponentProps<typeof ContextTreePanel>) {
  const files = useAgentFiles(props.projectId);
  return (
    <ContextTreePanel
      {...props}
      expandDelete={(entries) =>
        expandDeleteOf(
          files?.packages,
          props.treeState.tree,
          props.scheme === "home" ? "user" : "project",
          entries,
        )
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
    personalMount,
    personalTree,
    personalWritable,
    changes,
    onSelectFile,
    onPicked,
  } = useWriteSources();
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
      beforeTree={
        <MountedSpaceChanges
          projectId={projectId}
          changes={changes}
          listScope={changes.personal}
          mounted={mounted}
          canApply={personalWritable}
          activeDocumentId={activePersonalDocumentId}
          onPicked={onPicked}
        />
      }
    />
  );
}

function SpaceDraftHeader() {
  const { projectId, changes, changesCommands, activeDocumentId, onPicked } = useWriteSources();
  const shownDraft = useShownDraft(projectId);
  const listFilter = useMemo(
    () => ({ listId: changes.space?.listId ?? null }),
    [changes.space?.listId],
  );
  return (
    <ChangesSource
      key={changes.drafts.map((draft) => draft.id).join()}
      projectId={projectId}
      scope={changes}
      controller={changesCommands}
      listFilter={listFilter}
      canApply={changes.space?.canApply ?? false}
      canDiscard={changes.space?.canDiscard ?? false}
      showElsewhere
      isOpen={(file) =>
        file.documentId === activeDocumentId &&
        shownDraft(file.documentId)?.draftId === file.item.draftId
      }
      onPicked={onPicked}
    />
  );
}

function UnfiledActions() {
  const { catalogs, writable, projectId } = useWriteSources();
  const trash = useDeleteContextEntries(projectId);
  const shell = useShellTreeVersion();
  const draft = shell?.showing === "draft" ? shell.draftId : undefined;
  const { tree } = catalogs.space;
  const folder = tree?.findFolder(UNFILED_PATH);
  if (!writable.space || !tree || !folder) return null;
  const roots = tree.children(folder.entryId);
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

const SOURCES: Record<SourceKey, Source> = {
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
          onNewChat={() => void chat.openNewChat().then(() => onPicked?.())}
        />
      );
    },
  },
  space: treeSource("space", {
    badge: ({ changes }) => changes.spaceCount,
    BeforeTree: SpaceDraftHeader,
  }),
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
          <RevealedAgentTree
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
          editorWorkId={sources.editorWorkId}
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
  scratch: treeSource("scratch"),
  unfiled: treeSource("space", {
    rootPath: UNFILED_PATH,
    icon: Inbox,
    ExtraActions: UnfiledActions,
  }),
  trash: {
    label: () => t`Trash`,
    icon: Trash2,
    useDrop: () => useTrashDrop(useWriteSources().projectId),
    Body: ({ drop }) => {
      const { projectId, onPicked } = useWriteSources();
      return <TrashSource projectId={projectId} onPicked={onPicked} drop={drop} />;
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

function listedInUnfiled(scheme: TreeKey, path: string): boolean {
  return scheme === "space" && /^\/?\.meridian\/unfiled(?:\/|$)/.test(path);
}

function sourceShowing(scheme: TreeKey, path: string, shown: SourceKey): SourceKey | null {
  if (listedInUnfiled(scheme, path)) return "unfiled";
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
  activeScheme: mainScheme,
  activeWorkId,
  onSelectFile,
  onPicked,
}: Omit<
  WriteSources,
  | "catalogs"
  | "writable"
  | "personalMount"
  | "personalTree"
  | "personalWritable"
  | "changes"
  | "changesCommands"
  | "activeDocumentId"
  | "activeMountAlias"
  | "onMountedArea"
  | "showAgentFolders"
  | "closeAgentFolders"
> & {
  contextLive: boolean;
  activeScheme: ProjectContextTreeScheme | null;
  activeWorkId: string | null;
}) {
  const { personalMount } = useSpaceMounts(projectId);
  const scratchWorkId = useScopeScratchSource(projectId)?.owner.workId ?? null;
  const scratchWritable = useWorkState(projectId, scratchWorkId).kind !== "ended";
  const listed =
    mainScheme !== "scratch" || (scratchWorkId !== null && activeWorkId === scratchWorkId);
  const activeScheme = listed ? mainScheme : null;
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
  const mainChat = useChatNavigation().display;
  const mainChatKey = mainChat
    ? mainChat.kind === "thread"
      ? mainChat.threadId
      : mainChat.kind
    : null;
  const mountSource = (alias: string): SourceKey =>
    alias === PERSONAL_SPACE_ALIAS ? (personalMount !== null ? "personal" : "space") : "attached";
  const [picked, setPicked] = useState<PickedSource>(() => ({
    key: activeMountAlias !== null ? mountSource(activeMountAlias) : mainChat ? "chat" : "space",
  }));
  const shownRef = useRef(picked.key);
  shownRef.current = picked.key;
  const follow = useCallback((key: SourceKey) => {
    setPicked((current) => (current.key === key ? current : { key }));
  }, []);
  useEffect(() => {
    if (mainChatKey) follow("chat");
  }, [mainChatKey, follow]);
  const asked = useSidebarTabs((state) => state.asked);
  const settle = useSidebarTabs((state) => state.settle);
  useEffect(() => {
    if (!asked) return;
    setPicked({
      key: asked.source === "personal" && personalMount === null ? "space" : asked.source,
    });
    settle();
  }, [asked, settle, personalMount]);
  const trashShown = useTrashNavigation().shown;
  useEffect(() => {
    if (trashShown) follow("trash");
  }, [trashShown, follow]);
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
  const tabs = useMemo<readonly SourceKey[]>(
    () => [
      "chat",
      ...(personalMount === null ? TREE_TABS.filter((tab) => tab !== "personal") : TREE_TABS),
    ],
    [personalMount],
  );
  const foot = FOOT_SOURCES.filter((key) => key !== "scratch" || scratchWorkId);
  const source =
    (picked.key === "scratch" && !scratchWorkId) ||
    (picked.key === "personal" && personalMount === null)
      ? mainChat
        ? "chat"
        : activeMountAlias !== null
          ? mountSource(activeMountAlias)
          : (tabs.find((key) => key === activeScheme) ?? "space")
      : picked.key;
  if (source !== picked.key) setPicked({ key: source });
  const showAgentFolders = source === picked.key && picked.showAgentFolders === true;
  const closeAgentFolders = useCallback(() => setPicked(({ key }) => ({ key })), []);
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
    workId: scratchWorkId,
    enabled: contextLive,
    version,
  });
  const personalTree = useMountedTreeView(personalMount, {
    enabled: contextLive && personalMount !== null,
    version,
  });
  const mainTree = activeScheme && isTreeKey(activeScheme) ? activeScheme : null;
  const activePath =
    mainTree && activeDocumentId
      ? (catalogs[mainTree].tree?.findDocument(activeDocumentId)?.path ?? null)
      : null;
  const mountedDocumentId = activeMountAlias !== null ? activeDocumentId : null;
  useEffect(() => {
    if (activeMountAlias !== null) follow(mountSource(activeMountAlias));
  }, [activeMountAlias, mountedDocumentId, personalMount, follow]);
  useEffect(() => {
    if (activeMountAlias !== null || !mainTree) return;
    if (activePath === null && (mainTree === "home" || mainTree === "space")) return;
    const next = sourceShowing(mainTree, activePath ?? "", shownRef.current);
    if (next) follow(next);
  }, [activeMountAlias, mainTree, activePath, follow]);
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
      if (openSidebar) setPicked({ key: "personal" });
      else follow("personal");
      setRevealedFolder(null);
      return;
    }
    for (const scheme of TREE_SCHEMES) {
      const tree = catalogs[scheme].tree;
      const path = tree?.root.entryId === folderId ? "" : tree?.entry(folderId)?.path;
      if (path === undefined) continue;
      if (inFiles && listedInAgents(scheme, path) && (scheme === "home" || scheme === "space")) {
        setPicked({ key: scheme === "home" ? "agents" : "space", showAgentFolders: true });
      } else {
        const next = sourceShowing(scheme, path, shownRef.current);
        if (next) {
          if (openSidebar) setPicked({ key: next });
          else follow(next);
        }
      }
      setRevealedFolder(null);
      return;
    }
  }, [revealedFolder, catalogs, personalTree.tree, personalMount, follow]);
  const personalRef = useMemo(
    () =>
      personalMount ? ({ kind: "project", projectId: personalMount.targetSpaceId } as const) : null,
    [personalMount?.targetSpaceId],
  );
  const undo = useSidebarUndo(
    projectId,
    version,
    scratchListOf({ workId: scratchWorkId }),
    personalRef,
  );
  const body = useRef<HTMLDivElement>(null);
  useFocusSuccession(body, true, (container) => container);
  const { openDraftFile } = useItemLauncher();
  const selectFile = useCallback<WriteSources["onSelectFile"]>(
    (scheme, file, options) => {
      const draft = scheme === "space" && drafting && shell ? shell.draftOf(file.documentId) : null;
      if (!draft || !shell) return onSelectFile(scheme, file, options);
      openDraftFile(draft, shell.draftId);
      onPicked?.();
    },
    [drafting, shell, onSelectFile, openDraftFile, onPicked],
  );
  const { canEditSpace } = useSpaceRole(projectId);
  const ended = version.ended !== undefined;
  const personalWritable = !ended;
  const writable = useMemo(
    () =>
      Object.fromEntries(
        TREE_SCHEMES.map((scheme) => [
          scheme,
          scheme === "scratch"
            ? canEditSpace && scratchWritable && !catalogs.scratch.readOnly
            : scheme === "home" || (canEditSpace && !ended),
        ]),
      ) as Record<TreeKey, boolean>,
    [canEditSpace, scratchWritable, catalogs.scratch.readOnly, ended],
  );
  const areas = useMemo<MoveArea[]>(
    () => [
      ...TREE_SCHEMES.flatMap((scheme) => {
        const tree = catalogs[scheme].tree;
        return tree
          ? [
              {
                scheme,
                owner: { workId: scheme === "scratch" ? scratchWorkId : editorWorkId },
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
      scratchWorkId,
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
      personalMount,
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
      personalMount,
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
                : source === "unfiled" || source === "agents"
                  ? "space"
                  : isTreeKey(source)
                    ? source
                    : null;
            const root = treeScheme ? catalogs[treeScheme].tree?.root.entryId : undefined;
            if (root && undo.handles(event))
              undo.press(
                treeScheme === "scratch"
                  ? "scratch"
                  : treeScheme === "home"
                    ? "account"
                    : "project",
              );
          }}
        >
          <SourceTabs
            projectId={projectId}
            tabs={tabs}
            source={source}
            onSelect={(key) => setPicked({ key })}
          />
          <div className="flex min-h-0 flex-1 flex-col">
            <SourceView key={source} source={source} />
          </div>
          <div className="shrink-0 border-t border-border-subtle px-2 py-1">
            {foot.map((key) => (
              <FootSource
                key={key}
                source={key}
                current={key === source}
                onSelect={() => follow(key)}
              />
            ))}
          </div>
        </div>
      </EntryList>
    </WriteSourcesContext.Provider>
  );
}

function SourceView({ source }: { source: SourceKey }) {
  const { useDrop, Body } = SOURCES[source];
  const drop = useDrop();
  return <Body drop={drop} />;
}

function SourceTabs({
  projectId,
  tabs,
  source,
  onSelect,
}: {
  projectId: string;
  tabs: readonly SourceKey[];
  source: SourceKey;
  onSelect: (key: SourceKey) => void;
}) {
  const keys = tabListKeys(tabs, source, onSelect);
  const tab = (key: SourceKey) => (
    <SourceTab
      key={key}
      source={key}
      active={key === source}
      tabIndex={keys.tabIndex(key)}
      onSelect={() => onSelect(key)}
    />
  );
  return (
    <div className="flex shrink-0 items-center px-2 py-1 coarse:px-1">
      <div
        role="tablist"
        aria-label={t`Sidebar sections`}
        onKeyDown={keys.onKeyDown}
        className="-m-1 flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto p-1 coarse:gap-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tab("chat")}
        <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border coarse:mx-0.5" />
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
    (draftId) => shell?.showing === "draft" && draftId === shell.draftId,
  );
  if (!shell?.offered) return null;
  return (
    <DraftSwitcher
      label={t`Sidebar draft`}
      showing={shell.showing}
      owner={menu?.owner}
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
  const { label, icon, useDrop } = SOURCES[source];
  const { catalogs } = useWriteSources();
  const count =
    source === "unfiled"
      ? (catalogs.space.tree?.files().filter(({ path }) => path.startsWith("/.meridian/unfiled/"))
          .length ?? 0)
      : 0;
  const drop = useDrop(onSelect);
  return (
    <DropRegion state={drop.dropState} flush>
      <div {...drop.dropProps}>
        <ListRow
          icon={icon}
          title={label()}
          meta={count > 0 ? count : undefined}
          current={current}
          onOpen={onSelect}
        />
      </div>
    </DropRegion>
  );
}

const TAB_BUTTON =
  "focus-ring grid h-7 w-6 shrink-0 place-items-center rounded-md transition-colors coarse:size-11";

function SourceTab({
  source,
  active,
  tabIndex,
  onSelect,
}: {
  source: SourceKey;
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
