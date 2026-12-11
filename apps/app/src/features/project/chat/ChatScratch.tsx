import { t } from "@lingui/core/macro";
import type { ContextOwner } from "@meridian/contracts/protocol";
import { Folder, FolderOpen } from "lucide-react";
import { useMemo } from "react";
import { serverDocumentFromFile } from "@/client/project-shell/open-document-from-file";
import { useWorkState } from "@/client/query/work-state";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { dropdownGroupLabelClass } from "@/components/ui/dropdown-presentation";
import { ListLine, ListRow } from "@/components/ui/list-row";
import type { TreeView } from "@/core/project-tree/tree-view";
import { type TreeEnv, VirtualContextTree } from "../context/ContextTreeRows";
import type { MoveArea } from "../context/entry-drag/move-plan";
import { EntryList, useEntryList } from "../context/entry-drag/use-entry-list";
import type { TreeSection } from "../context/flatten-tree";
import { treeFolderIds } from "../context/tree-expansion-state";
import { useDeleteContextEntries } from "../context/use-delete-context-entries";
import type { EntryCapabilities } from "../context/use-entry-interaction";
import { useScratchTrees } from "../context/use-scratch-trees";
import { useTreeExpansion } from "../context/use-tree-expansion";
import { useTreeFeedback } from "../context/use-tree-feedback";
import { useOpenDocumentInEditor } from "../routing/use-open-document-in-editor";
import { useOptionalMainItem } from "../views";
import { useChatScratchSource } from "./use-chat-scratch-source";

function useOpenDocumentId(): string | undefined {
  const item = useOptionalMainItem()?.item;
  return item?.kind === "document" ? item.documentId : undefined;
}

function useChatScratch(projectId: string, threadId: string | null) {
  const source = useChatScratchSource(projectId, threadId);
  const { primary, earlier } = useScratchTrees(projectId, source);
  const editable =
    useWorkState(projectId, source?.owner.workId).kind !== "ended" && !primary.readOnly;
  const areas = useMemo<MoveArea[]>(
    () => [
      ...(primary.tree && source
        ? [
            {
              scheme: "scratch" as const,
              owner: source.owner,
              tree: primary.tree,
              writable: editable,
            },
          ]
        : []),
      ...(earlier.tree && source?.earlierRootThreadId
        ? [
            {
              scheme: "scratch" as const,
              owner: { rootThreadId: source.earlierRootThreadId },
              tree: earlier.tree,
              writable: !earlier.readOnly,
            },
          ]
        : []),
    ],
    [primary.tree, earlier.tree, earlier.readOnly, source, editable],
  );
  const earlierId = source?.earlierRootThreadId;
  const hasEarlier = Boolean(earlierId && earlier.tree?.files().length);
  const ready = primary.isComplete && (!earlierId || earlier.isComplete);
  const hasRows = Boolean(primary.tree?.children(primary.tree.root.entryId).length) || hasEarlier;
  return {
    source,
    primary,
    earlier,
    editable,
    areas,
    hasEarlier,
    hasRows,
    ready,
    isError: primary.isError || (Boolean(earlierId) && earlier.isError),
  };
}

type ChatScratch = ReturnType<typeof useChatScratch>;

export function MenuScratchSection({
  projectId,
  threadId,
  onPicked,
}: {
  projectId: string;
  threadId: string | null;
  onPicked?: () => void;
}) {
  const scratch = useChatScratch(projectId, threadId);
  const list = useEntryList({ projectId, areas: scratch.areas });
  if (!scratch.source) return null;
  return (
    <section aria-label={scratch.source.heading}>
      <h3 className={dropdownGroupLabelClass}>{scratch.source.heading}</h3>
      <EntryList list={list}>
        <div className="px-2">
          <ChatScratchTree projectId={projectId} scratch={scratch} depth={1} onPicked={onPicked} />
        </div>
        <ChatScratchStatus scratch={scratch} />
      </EntryList>
    </section>
  );
}

function ChatScratchStatus({ scratch }: { scratch: ChatScratch }) {
  if (scratch.isError) return <InlineErrorRow message={t`Scratch couldn’t load`} />;
  if (!scratch.ready) return <div aria-busy className="min-h-8" />;
  if (scratch.hasRows) return null;
  return <ListLine density="menu">{t`No scratch notes yet.`}</ListLine>;
}

function ChatScratchTree({
  projectId,
  scratch,
  depth,
  onPicked,
}: {
  projectId: string;
  scratch: ChatScratch;
  depth: number;
  onPicked?: () => void;
}) {
  const { source, primary, earlier, editable, hasEarlier, ready, isError } = scratch;
  const openId = useOpenDocumentId();
  const openNote = useOpenDocumentInEditor();
  const deleteEntries = useDeleteContextEntries(projectId);
  const earlierNotices = useTreeFeedback(earlier.tree);
  const primaryNotices = useTreeFeedback(primary.tree);
  const folderIds = useMemo(() => {
    if (!ready) return null;
    const folders = (tree: TreeView | null) =>
      tree
        ? treeFolderIds((parent) =>
            tree
              .children(parent ?? tree.root.entryId)
              .filter((node) => node.kind === "dir")
              .map((node) => node.entryId),
          )
        : [];
    return [
      ...folders(primary.tree),
      ...(hasEarlier ? [EARLIER_NOTES_ID, ...folders(earlier.tree)] : []),
    ];
  }, [ready, primary.tree, earlier.tree, hasEarlier]);
  const expansion = useTreeExpansion(
    projectId,
    `chat-scratch:${source ? JSON.stringify([source.owner, source.earlierRootThreadId]) : "none"}`,
    folderIds,
  );
  const { isExpanded, toggleEntry } = expansion;
  const earlierOwner = useMemo<ContextOwner | null>(
    () => (source?.earlierRootThreadId ? { rootThreadId: source.earlierRootThreadId } : null),
    [source?.earlierRootThreadId],
  );
  const earlierEnv = useMemo<TreeEnv | null>(
    () =>
      earlier.tree && earlierOwner
        ? {
            projectId,
            scheme: "scratch",
            owner: earlierOwner,
            capabilities: !earlier.readOnly ? SCRATCH_ACTIONS : READ_ONLY,
            tree: earlier.tree,
            activeDocumentId: openId ?? null,
            notices: earlierNotices,
            onSelectFile: (_scheme, file) => {
              earlierNotices.end();
              const tab = serverDocumentFromFile("scratch", file, earlierOwner);
              if (!tab) return;
              openNote(tab);
              onPicked?.();
            },
            onRequestDelete: deleteEntries,
            isExpanded,
            toggleEntry,
          }
        : null,
    [
      projectId,
      earlier.tree,
      earlier.readOnly,
      earlierOwner,
      openId,
      earlierNotices,
      openNote,
      onPicked,
      deleteEntries,
      isExpanded,
      toggleEntry,
    ],
  );
  const primaryEnv = useMemo<TreeEnv | null>(
    () =>
      primary.tree && source
        ? {
            projectId,
            scheme: "scratch",
            owner: source.owner,
            capabilities: editable ? SCRATCH_ACTIONS : READ_ONLY,
            tree: primary.tree,
            activeDocumentId: openId ?? null,
            notices: primaryNotices,
            onSelectFile: (_scheme, file) => {
              primaryNotices.end();
              const tab = serverDocumentFromFile("scratch", file, source.owner);
              if (!tab) return;
              openNote(tab);
              onPicked?.();
            },
            onRequestDelete: deleteEntries,
            isExpanded,
            toggleEntry,
          }
        : null,
    [
      projectId,
      primary.tree,
      source,
      editable,
      openId,
      primaryNotices,
      openNote,
      onPicked,
      deleteEntries,
      isExpanded,
      toggleEntry,
    ],
  );
  const earlierOpen = isExpanded(EARLIER_NOTES_ID);
  const sections = useMemo<TreeSection[]>(() => {
    const result: TreeSection[] = [];
    if (hasEarlier && earlier.tree && earlierEnv) {
      result.push({
        id: "earlier",
        header: {
          depth,
          isOpen: earlierOpen,
          onToggle: () => toggleEntry(EARLIER_NOTES_ID),
          render: ({ treeItem, focusKey }) => (
            <ListRow
              icon={earlierOpen ? FolderOpen : Folder}
              title={t`Earlier notes`}
              depth={depth}
              controlProps={{
                role: "treeitem",
                "aria-level": treeItem.level,
                "aria-posinset": treeItem.posInSet,
                "aria-setsize": treeItem.setSize,
                "aria-expanded": earlierOpen,
                tabIndex: treeItem.tabIndex,
                "data-tree-focus-key": focusKey,
              }}
              onOpen={() => toggleEntry(EARLIER_NOTES_ID)}
            />
          ),
        },
        tree: {
          env: earlierEnv,
          rootId: earlier.tree.root.entryId,
          rootPath: "",
          baseDepth: depth + 1,
        },
      });
    }
    if (primary.tree && primaryEnv) {
      result.push({
        id: "primary",
        tree: {
          env: primaryEnv,
          rootId: primary.tree.root.entryId,
          rootPath: "",
          baseDepth: depth,
        },
      });
    }
    return result;
  }, [
    hasEarlier,
    earlier.tree,
    earlierEnv,
    earlierOpen,
    depth,
    toggleEntry,
    primary.tree,
    primaryEnv,
  ]);

  // Wait for both trees: Earlier notes arriving above current Scratch would push the open note
  // out of view after the tree already revealed it.
  if (!source || !(ready || isError) || sections.length === 0) return null;
  return <VirtualContextTree sections={sections} label={source.heading} />;
}

const EARLIER_NOTES_ID = "earlier:scratch";
const SCRATCH_ACTIONS: EntryCapabilities = ["rename", "move", "copy", "delete"];
const READ_ONLY: EntryCapabilities = ["copy"];
