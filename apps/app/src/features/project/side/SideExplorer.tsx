import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { entrySegment, type SpaceDocumentStat } from "@meridian/contracts/protocol";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Folder, Search } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useBrowseDocumentStats } from "@/client/query/useBrowseDocumentStats";
import { useProject } from "@/client/query/useProjectList";
import { type DrillNode, type DrillTree, useDrill } from "@/components/app/DrillInMenu";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow, ListRowField } from "@/components/ui/list-row";
import { PickerSection } from "@/components/ui/picker";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { cn } from "@/lib/utils";
import { useOnScreenChatScratchSource } from "../chat/use-chat-scratch-source";
import { EntryDestinationPicker } from "../context/EntryDestinationPicker";
import { EntryNameField } from "../context/EntryNameField";
import { useDeleteContextEntries } from "../context/use-delete-context-entries";
import { type EntryCapabilities, useEntryInteraction } from "../context/use-entry-interaction";
import {
  type ProjectMenuFolder,
  type ProjectMenuSource,
  useProjectMenuSource,
} from "../context/use-project-menu-source";
import { useRenameEntryForm } from "../context/use-rename-entry-form";

const NO_TRAIL: readonly DrillNode[] = [];
const NAME_COLLATOR = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const NUMBER_FORMAT = new Intl.NumberFormat();

export function compareBrowseNames(a: string, b: string): number {
  return NAME_COLLATOR.compare(a, b);
}

export type SortDir = "asc" | "desc";
export type ColumnSort<T extends string> = { by: T; dir: SortDir };

export function toggleBrowseSort<T extends string>(
  current: ColumnSort<T>,
  field: T,
  defaultDir: SortDir,
): ColumnSort<T> {
  if (current.by !== field) return { by: field, dir: defaultDir };
  return { by: field, dir: current.dir === "asc" ? "desc" : "asc" };
}

export function BrowseColumnBar({ children }: { children: ReactNode }) {
  return (
    <div className="mb-1 flex h-7 items-center gap-2 border-b border-border-subtle px-2 text-xs font-medium text-muted-foreground select-none">
      {children}
    </div>
  );
}

export function BrowseColumnButton({
  active,
  dir,
  align = "right",
  onClick,
  className,
  children,
}: {
  active: boolean;
  dir: SortDir;
  align?: "left" | "right";
  onClick: () => void;
  className?: string;
  children: ReactNode;
}) {
  const icon = active ? (
    dir === "asc" ? (
      <ChevronUp className="size-3 shrink-0" aria-hidden />
    ) : (
      <ChevronDown className="size-3 shrink-0" aria-hidden />
    )
  ) : null;
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "focus-ring flex items-center gap-1 rounded px-0.5 py-0.5 transition-colors hover:text-foreground",
        align === "left" ? "min-w-0 flex-1 text-left" : "shrink-0 justify-end",
        active && "text-foreground",
        className,
      )}
    >
      {align === "right" ? icon : null}
      {children}
      {align === "left" ? icon : null}
    </button>
  );
}

type SortField = "name" | "modified" | "size";
type BrowseSort = ColumnSort<SortField>;

const DEFAULT_SORT: BrowseSort = { by: "name", dir: "asc" };

export type SideExplorerState = {
  scopeRef: RefObject<HTMLDivElement | null>;
  tree: DrillTree;
  projectId: string;
  trail: readonly DrillNode[];
  folder: DrillNode | null;
  folderTarget: ProjectMenuFolder | null;
  flattenedRoot: boolean;
  entries: ReturnType<typeof useDrill>["entries"];
  listState: "ready" | "loading" | "failed";
  locate: ProjectMenuSource["locate"];
  enter: (node: DrillNode) => void;
  back: () => void;
  jumpAndFocus: (folderId: string | null) => void;
};

export function useSideExplorer({
  projectId,
  folderId,
  onNavigateFolder,
  editableOnly = true,
}: {
  projectId: string;
  /** Controlled folder id (`null` = root). Omit for uncontrolled local drill state (e.g. SidePicker popover). */
  folderId?: string | null;
  onNavigateFolder?: (folderId: string | null) => void;
  editableOnly?: boolean;
}): SideExplorerState {
  const project = useProject(projectId);
  const scratch = useOnScreenChatScratchSource(projectId);
  const flattenRoot = Boolean(project?.isPersonal) && !scratch;
  const { tree, loadState, folderFor, locate } = useProjectMenuSource({
    projectId,
    title: project?.title ?? "",
    scratch,
    own: null,
    flattenRoot,
  });
  const { scopeRef, trail, folder, entries, enter, back, jump } = useDrill({
    tree,
    hereIds: [],
    openAt: NO_TRAIL,
    isDisabled: (node) => editableOnly && !node.folder && node.editable === false,
    rowSelector: "[data-list-item]:not(:disabled)",
  });
  const controlled = folderId !== undefined;
  const shownFolderId = folder?.id ?? null;
  useEffect(() => {
    if (controlled && folderId !== shownFolderId) jump(folderId);
  }, [controlled, folderId, shownFolderId, jump]);
  const enterAndRecord = (node: DrillNode) => {
    enter(node);
    onNavigateFolder?.(node.id);
  };
  const backAndRecord = () => {
    const parentId = trail.length > 1 ? (trail[trail.length - 2]?.id ?? null) : null;
    back();
    onNavigateFolder?.(parentId);
  };
  const jumpAndFocus = (targetId: string | null) => {
    jump(targetId);
    onNavigateFolder?.(targetId);
    requestAnimationFrame(() => {
      scopeRef.current?.querySelector<HTMLElement>("[data-list-item]:not(:disabled)")?.focus();
    });
  };
  return {
    scopeRef,
    tree,
    projectId,
    trail,
    folder,
    folderTarget: folder ? folderFor(folder.id) : flattenRoot ? folderFor("area:space") : null,
    flattenedRoot: flattenRoot,
    entries,
    listState: loadState(trail),
    locate,
    enter: enterAndRecord,
    back: backAndRecord,
    jumpAndFocus,
  };
}

export function SideExplorerBreadcrumbs({
  explorer,
  showRoot = false,
}: {
  explorer: SideExplorerState;
  showRoot?: boolean;
}) {
  const { folder, trail, jumpAndFocus } = explorer;
  const navRef = useRef<HTMLElement>(null);
  const trailKey = trail.map((crumb) => crumb.id).join("/");
  useEffect(() => {
    const nav = navRef.current;
    if (nav && trailKey) nav.scrollLeft = nav.scrollWidth;
  }, [trailKey]);
  if (!folder && !showRoot) return null;
  const atRoot = trail.length === 0;
  return (
    <nav
      ref={navRef}
      aria-label={t`Folder path`}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs text-muted-foreground"
    >
      {atRoot ? (
        <span className="shrink-0 px-1 py-0.5 font-medium text-foreground">/</span>
      ) : (
        <button
          type="button"
          aria-label={t`All files`}
          onClick={() => jumpAndFocus(null)}
          className="focus-ring shrink-0 rounded px-1 py-0.5 transition-colors hover:bg-ink-fill hover:text-foreground coarse:min-h-11 coarse:px-2"
        >
          /
        </button>
      )}
      {trail.map((crumb, index) => {
        const isLast = index === trail.length - 1;
        const crumbName = crumb.title ?? entrySegment(crumb.name, crumb.suffix);
        return (
          <Fragment key={crumb.id}>
            {index > 0 ? (
              <span aria-hidden className="shrink-0 text-muted-foreground/60">
                /
              </span>
            ) : null}
            {isLast ? (
              <span className="shrink-0 whitespace-nowrap px-1 py-0.5 font-medium text-foreground">
                {crumbName}
              </span>
            ) : (
              <button
                type="button"
                onClick={() => jumpAndFocus(crumb.id)}
                className="focus-ring shrink-0 rounded px-1 py-0.5 transition-colors hover:bg-ink-fill hover:text-foreground coarse:min-h-11 coarse:px-2"
              >
                {crumbName}
              </button>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}

export function SideExplorerHeader({ explorer }: { explorer: SideExplorerState }) {
  const { folder, back } = explorer;
  if (!folder) return null;
  return (
    <div className="-mx-1.5 -mt-1.5 flex shrink-0 items-center gap-0.5 border-b border-border-subtle px-1.5 py-1">
      <IconButton
        size="sm"
        variant="ghost"
        label={t`Back from ${folder.title ?? entrySegment(folder.name, folder.suffix)}`}
        onClick={back}
        className="size-6 shrink-0 text-muted-foreground"
      >
        <ChevronLeft aria-hidden className="size-4" />
      </IconButton>
      <SideExplorerBreadcrumbs explorer={explorer} />
    </div>
  );
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatModified(timestampMs: number | null): string {
  if (timestampMs === null || Number.isNaN(timestampMs)) return "—";
  const date = new Date(timestampMs);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
    return t`Today, ${time}`;
  }
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function statModifiedMs(stat: SpaceDocumentStat | undefined): number | null {
  if (!stat) return null;
  const ms = Date.parse(stat.updatedAt);
  return Number.isNaN(ms) ? null : ms;
}

/** Latest edit under a folder, cached per tree and stats so a root folder walks the tree once. */
function folderModifiedLookup(tree: DrillTree, stats: Record<string, SpaceDocumentStat>) {
  const cache = new Map<string, number | null>();
  const latest = (folderId: string): number | null => {
    const cached = cache.get(folderId);
    if (cached !== undefined) return cached;
    cache.set(folderId, null);
    let result: number | null = null;
    for (const child of tree.children(folderId)) {
      const candidate = child.folder
        ? latest(child.id)
        : statModifiedMs(stats[child.documentId ?? child.id]);
      if (candidate !== null && (result === null || candidate > result)) result = candidate;
    }
    cache.set(folderId, result);
    return result;
  };
  return latest;
}

type RowMeta = {
  modifiedMs: number | null;
  sizeValue: number;
  sizeLabel: string;
};

export type SearchSubtreeMatch = {
  node: DrillNode;
  here: boolean;
  disabled: boolean;
  detail?: string;
};

export function searchSubtree(
  tree: DrillTree,
  rootFolderId: string | null,
  query: string,
  editableOnly = false,
): SearchSubtreeMatch[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];
  const matches: SearchSubtreeMatch[] = [];
  const seen = new Set<string>();
  const walk = (nodes: readonly DrillNode[], trailNames: readonly string[]) => {
    for (const node of nodes) {
      if (seen.has(node.id)) continue;
      seen.add(node.id);
      const disabled = editableOnly && !node.folder && node.editable === false;
      const label = node.title ?? entrySegment(node.name, node.suffix);
      const fullPath = trailNames.length > 0 ? `${trailNames.join(" / ")} / ${label}` : label;
      const haystack = fullPath.toLowerCase();
      if (!disabled && terms.every((term) => haystack.includes(term))) {
        matches.push({
          node,
          here: false,
          disabled: false,
          detail: trailNames.length > 0 ? trailNames.join(" / ") : undefined,
        });
      }
      if (node.folder) {
        walk(tree.children(node.id), [...trailNames, label]);
      }
    }
  };
  walk(tree.children(rootFolderId), []);
  return matches;
}

export type BrowseList = ReturnType<typeof useBrowseList>;

/** The rows a Browse list shows, in display order: the open folder, or, when `search` is set, matches anywhere under it. */
export function useBrowseList(
  explorer: SideExplorerState,
  {
    showColumns,
    search,
    editableOnly,
  }: { showColumns: boolean; search: string | null; editableOnly: boolean },
) {
  const { tree, projectId, folder, entries } = explorer;
  const [sort, setSort] = useState<BrowseSort>(DEFAULT_SORT);
  const stats = useBrowseDocumentStats(projectId, showColumns);
  const folderModified = useMemo(() => folderModifiedLookup(tree, stats), [tree, stats]);

  const rowMeta = (node: DrillNode): RowMeta => {
    if (node.folder) {
      const count = tree.children(node.id).length;
      return {
        modifiedMs: folderModified(node.id),
        sizeValue: count,
        sizeLabel: count === 1 ? t`1 item` : t`${count} items`,
      };
    }
    const stat = stats[node.documentId ?? node.id];
    const modifiedMs = statModifiedMs(stat);
    if (stat?.wordCount !== undefined) {
      const formatted = NUMBER_FORMAT.format(stat.wordCount);
      return {
        modifiedMs,
        sizeValue: stat.wordCount,
        sizeLabel: stat.wordCount === 1 ? t`1 word` : t`${formatted} words`,
      };
    }
    if (stat?.sizeBytes !== undefined)
      return { modifiedMs, sizeValue: stat.sizeBytes, sizeLabel: formatBytes(stat.sizeBytes) };
    return { modifiedMs, sizeValue: -1, sizeLabel: "—" };
  };
  const baseEntries: readonly SearchSubtreeMatch[] =
    search === null ? entries : searchSubtree(tree, folder?.id ?? null, search, editableOnly);
  const rows = baseEntries.map((entry) => ({
    ...entry,
    meta: showColumns ? rowMeta(entry.node) : null,
  }));
  if (showColumns) {
    const sign = sort.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (a.node.folder !== b.node.folder) return a.node.folder ? -1 : 1;
      const byName = compareBrowseNames(a.node.name, b.node.name);
      if (sort.by === "name") return sign * byName;
      const va = (sort.by === "modified" ? a.meta?.modifiedMs : a.meta?.sizeValue) ?? -1;
      const vb = (sort.by === "modified" ? b.meta?.modifiedMs : b.meta?.sizeValue) ?? -1;
      return va !== vb ? sign * (va - vb) : byName;
    });
  }
  return { rows, sort, setSort, search };
}

export function SideExplorerList({
  explorer,
  list,
  current,
  onPick,
  showColumns = false,
}: {
  explorer: SideExplorerState;
  list: BrowseList;
  current: string | null;
  onPick: (documentId: string) => void;
  showColumns?: boolean;
}) {
  const { scopeRef, folder, flattenedRoot, listState, enter, back, jumpAndFocus } = explorer;
  const { rows, sort, setSort, search } = list;
  const searchActive = search !== null;
  const emptySearch = searchActive && rows.length === 0;

  return (
    <div className={emptySearch ? "flex min-h-0 flex-1 flex-col" : undefined}>
      {showColumns ? (
        <BrowseColumnBar>
          <BrowseColumnButton
            align="left"
            active={sort.by === "name"}
            dir={sort.dir}
            onClick={() => setSort((prev) => toggleBrowseSort(prev, "name", "asc"))}
          >
            <Trans>Name</Trans>
          </BrowseColumnButton>
          <BrowseColumnButton
            active={sort.by === "modified"}
            dir={sort.dir}
            onClick={() => setSort((prev) => toggleBrowseSort(prev, "modified", "desc"))}
            className="hidden w-36 @md:flex"
          >
            <Trans>Modified</Trans>
          </BrowseColumnButton>
          <BrowseColumnButton
            active={sort.by === "size"}
            dir={sort.dir}
            onClick={() => setSort((prev) => toggleBrowseSort(prev, "size", "desc"))}
            className="w-24"
          >
            <Trans>Size</Trans>
          </BrowseColumnButton>
          <span className="w-6 shrink-0" aria-hidden />
        </BrowseColumnBar>
      ) : null}
      {emptySearch ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center text-sm text-muted-foreground">
          {search?.trim() ? (
            <>
              <Folder className="size-8 text-muted-foreground/40" aria-hidden />
              <p>
                <Trans>No results found</Trans>
              </p>
            </>
          ) : (
            <>
              <Search className="size-8 text-muted-foreground/40" aria-hidden />
              <p>
                <Trans>Type to find files and folders</Trans>
              </p>
            </>
          )}
        </div>
      ) : (
        // biome-ignore lint/a11y/noStaticElementInteractions: only catches ArrowLeft bubbling from the rows, which are the focusable controls.
        <div
          ref={scopeRef}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" && folder && !searchActive) {
              event.preventDefault();
              back();
            }
          }}
        >
          <PickerSection
            state={
              (folder || flattenedRoot) && rows.length === 0 ? (
                <ListLine density="menu" iconSlot status={listState === "loading"}>
                  {listState === "loading" ? (
                    <Trans>Loading…</Trans>
                  ) : listState === "failed" ? (
                    <Trans>Couldn't open this folder.</Trans>
                  ) : folder ? (
                    <Trans>This folder is empty.</Trans>
                  ) : (
                    <Trans>No files yet.</Trans>
                  )}
                </ListLine>
              ) : undefined
            }
          >
            {rows.map(({ node, here, disabled, detail, meta }) => {
              const onOpen = () =>
                node.folder
                  ? searchActive
                    ? jumpAndFocus(node.id)
                    : enter(node)
                  : onPick(node.documentId ?? node.id);
              const located = showColumns ? explorer.locate(node.id) : null;
              if (located) {
                return (
                  <li key={node.id}>
                    <BrowseEntryRow
                      projectId={explorer.projectId}
                      located={located}
                      node={node}
                      current={!node.folder && (node.documentId ?? node.id) === current}
                      selected={here}
                      disabled={disabled}
                      detail={detail}
                      meta={meta}
                      onOpen={onOpen}
                    />
                  </li>
                );
              }
              return (
                <li key={node.id}>
                  <ListRow
                    density="menu"
                    current={!node.folder && (node.documentId ?? node.id) === current}
                    selected={here}
                    disabled={disabled}
                    onOpen={onOpen}
                    leading={
                      <node.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                    }
                    title={node.name}
                    suffix={node.suffix}
                    detail={detail}
                    trailing={
                      meta ? (
                        <span className="flex shrink-0 items-center gap-2 pr-6 text-xs tabular-nums text-muted-foreground">
                          <span className="hidden w-36 truncate text-right @md:inline-block">
                            {formatModified(meta.modifiedMs)}
                          </span>
                          <span className="inline-block w-24 truncate text-right">
                            {meta.sizeLabel}
                          </span>
                        </span>
                      ) : node.folder ? (
                        <ChevronRight
                          className="size-4 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      ) : undefined
                    }
                  />
                </li>
              );
            })}
          </PickerSection>
        </div>
      )}
    </div>
  );
}

const WRITABLE_BROWSE_CAPABILITIES: EntryCapabilities = ["rename", "move", "copy", "delete"];
const READ_ONLY_BROWSE_CAPABILITIES: EntryCapabilities = ["copy"];

function BrowseEntryRow({
  projectId,
  located,
  node,
  current,
  selected,
  disabled,
  detail,
  meta,
  onOpen,
}: {
  projectId: string;
  located: NonNullable<ReturnType<ProjectMenuSource["locate"]>>;
  node: DrillNode;
  current: boolean;
  selected: boolean;
  disabled: boolean;
  detail?: string;
  meta: RowMeta | null;
  onOpen: () => void;
}) {
  const targetProjectId =
    located.tree.list?.kind === "project" ? located.tree.list.projectId : projectId;
  const deleteEntries = useDeleteContextEntries(projectId, "main", LIVE_VERSION, targetProjectId);
  const interaction = useEntryInteraction({
    projectId,
    node: located.entry,
    owner: located.owner,
    scheme: located.scheme,
    capabilities: located.writable ? WRITABLE_BROWSE_CAPABILITIES : READ_ONLY_BROWSE_CAPABILITIES,
    onRequestDelete: deleteEntries,
  });

  if (interaction.renaming) {
    return (
      <EntryRenameRow
        options={{ ...interaction.rename, list: located.tree.list }}
        icon={node.icon}
      />
    );
  }

  return (
    <EntryDestinationPicker {...interaction.picker}>
      <ListRow
        ref={interaction.controlRef}
        density="menu"
        current={current}
        selected={selected}
        disabled={disabled}
        onOpen={onOpen}
        leading={<node.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
        title={node.name}
        suffix={node.suffix}
        detail={detail}
        accessory={
          meta ? (
            <span className="flex shrink-0 items-center gap-2 pr-1 text-xs tabular-nums text-muted-foreground">
              <span className="hidden w-36 truncate text-right @md:inline-block">
                {formatModified(meta.modifiedMs)}
              </span>
              <span className="inline-block w-24 truncate text-right">{meta.sizeLabel}</span>
            </span>
          ) : undefined
        }
        menu={interaction.menu}
        revealActions
      />
    </EntryDestinationPicker>
  );
}

export function EntryRenameRow({
  options,
  icon,
}: {
  options: Parameters<typeof useRenameEntryForm>[0];
  icon: DrillNode["icon"];
}) {
  const form = useRenameEntryForm(options);
  return (
    <ListRowField icon={icon}>
      <EntryNameField form={form} label={t`Rename`} />
    </ListRowField>
  );
}
