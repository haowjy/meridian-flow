import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { entrySegment, type SpaceDocumentStat } from "@meridian/contracts/protocol";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import {
  Fragment,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useProject } from "@/client/query/useProjectList";
import { useSpaceDocumentStats } from "@/client/query/useSpaceDocumentStats";
import { type DrillNode, type DrillTree, useDrill } from "@/components/app/DrillInMenu";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { PickerSection } from "@/components/ui/picker";
import { cn } from "@/lib/utils";
import { useOnScreenChatScratchSource } from "../chat/use-chat-scratch-source";
import { useProjectMenuSource } from "../context/use-project-menu-source";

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
  entries: ReturnType<typeof useDrill>["entries"];
  listState: "ready" | "loading" | "failed";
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
  const { tree, loadState } = useProjectMenuSource({
    projectId,
    title: project?.title ?? "",
    scratch,
    own: null,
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
    entries,
    listState: loadState(trail),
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

function latestDescendantModified(
  tree: DrillTree,
  folderId: string,
  stats: Record<string, SpaceDocumentStat>,
  seen = new Set<string>(),
): number | null {
  if (seen.has(folderId)) return null;
  seen.add(folderId);
  let latest: number | null = null;
  for (const child of tree.children(folderId)) {
    const candidate = child.folder
      ? latestDescendantModified(tree, child.id, stats, seen)
      : (() => {
          const stat = stats[child.documentId ?? child.id];
          if (!stat) return null;
          const ms = Date.parse(stat.updatedAt);
          return Number.isNaN(ms) ? null : ms;
        })();
    if (candidate !== null && (latest === null || candidate > latest)) {
      latest = candidate;
    }
  }
  return latest;
}

type RowMeta = {
  modifiedMs: number | null;
  sizeValue: number;
  sizeLabel: string;
};

export function SideExplorerList({
  explorer,
  current,
  onPick,
  showColumns = false,
}: {
  explorer: SideExplorerState;
  current: string | null;
  onPick: (documentId: string) => void;
  showColumns?: boolean;
}) {
  const { scopeRef, tree, projectId, folder, entries, listState, enter, back } = explorer;
  const [sort, setSort] = useState<BrowseSort>(DEFAULT_SORT);
  const columnsActive = showColumns;
  const stats = useSpaceDocumentStats(projectId, columnsActive);

  const metaById = useMemo(() => {
    const map = new Map<string, RowMeta>();
    if (!columnsActive) return map;
    for (const { node } of entries) {
      if (node.folder) {
        const count = tree.children(node.id).length;
        map.set(node.id, {
          modifiedMs: latestDescendantModified(tree, node.id, stats),
          sizeValue: count,
          sizeLabel: count === 1 ? t`1 item` : t`${count} items`,
        });
      } else {
        const stat = stats[node.documentId ?? node.id];
        const modifiedMs = stat ? Date.parse(stat.updatedAt) : null;
        if (stat?.wordCount !== undefined) {
          const formatted = NUMBER_FORMAT.format(stat.wordCount);
          map.set(node.id, {
            modifiedMs,
            sizeValue: stat.wordCount,
            sizeLabel: stat.wordCount === 1 ? t`1 word` : t`${formatted} words`,
          });
        } else if (stat?.sizeBytes !== undefined) {
          map.set(node.id, {
            modifiedMs,
            sizeValue: stat.sizeBytes,
            sizeLabel: formatBytes(stat.sizeBytes),
          });
        } else {
          map.set(node.id, {
            modifiedMs,
            sizeValue: -1,
            sizeLabel: "—",
          });
        }
      }
    }
    return map;
  }, [columnsActive, entries, stats, tree]);

  const orderedEntries = useMemo(() => {
    if (!columnsActive) return entries;
    const sign = sort.dir === "asc" ? 1 : -1;
    return [...entries].sort((a, b) => {
      if (a.node.folder !== b.node.folder) return a.node.folder ? -1 : 1;
      if (sort.by === "name") {
        return sign * NAME_COLLATOR.compare(a.node.name, b.node.name);
      }
      const metaA = metaById.get(a.node.id);
      const metaB = metaById.get(b.node.id);
      if (sort.by === "modified") {
        const ma = metaA?.modifiedMs ?? -1;
        const mb = metaB?.modifiedMs ?? -1;
        if (ma !== mb) return sign * (ma - mb);
      } else if (sort.by === "size") {
        const sa = metaA?.sizeValue ?? -1;
        const sb = metaB?.sizeValue ?? -1;
        if (sa !== sb) return sign * (sa - sb);
      }
      return NAME_COLLATOR.compare(a.node.name, b.node.name);
    });
  }, [columnsActive, entries, metaById, sort]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only catches ArrowLeft bubbling from the rows, which are the focusable controls.
    <div
      ref={scopeRef}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" && folder) {
          event.preventDefault();
          back();
        }
      }}
    >
      {columnsActive && orderedEntries.length > 0 ? (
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
        </BrowseColumnBar>
      ) : null}
      <PickerSection
        state={
          folder && orderedEntries.length === 0 ? (
            <ListLine density="menu" iconSlot status={listState === "loading"}>
              {listState === "loading" ? (
                <Trans>Loading…</Trans>
              ) : listState === "failed" ? (
                <Trans>Couldn't open this folder.</Trans>
              ) : (
                <Trans>This folder is empty.</Trans>
              )}
            </ListLine>
          ) : undefined
        }
      >
        {orderedEntries.map(({ node, here, disabled }) => {
          const meta = columnsActive ? metaById.get(node.id) : undefined;
          return (
            <li key={node.id}>
              <ListRow
                density="menu"
                current={!node.folder && (node.documentId ?? node.id) === current}
                selected={here}
                disabled={disabled}
                onOpen={() => (node.folder ? enter(node) : onPick(node.documentId ?? node.id))}
                leading={
                  <node.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                }
                title={node.name}
                suffix={node.suffix}
                trailing={
                  columnsActive ? (
                    <span className="flex shrink-0 items-center gap-2 text-xs tabular-nums text-muted-foreground">
                      <span className="hidden w-36 truncate text-right @md:inline-block">
                        {formatModified(meta?.modifiedMs ?? null)}
                      </span>
                      <span className="inline-block w-24 truncate text-right">
                        {meta?.sizeLabel ?? "—"}
                      </span>
                    </span>
                  ) : node.folder ? (
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  ) : undefined
                }
              />
            </li>
          );
        })}
      </PickerSection>
    </div>
  );
}
