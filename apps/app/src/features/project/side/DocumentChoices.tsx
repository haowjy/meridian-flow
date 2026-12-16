import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { searchableProsePath } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { FilePlus } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useLiveTabs } from "@/client/project-shell/live-tabs";
import { useProject } from "@/client/query/useProjectList";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { useRecentDocuments } from "@/client/query/useRecentDocuments";
import { type AccountRecentItem, readableRecentPath } from "@/client/recents";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { Picker, PickerResults, PickerSearch, PickerSection } from "@/components/ui/picker";
import { RowContextMenu } from "@/components/ui/row-menu";
import { SearchField } from "@/components/ui/search-field";
import { ToolbarDivider } from "@/components/ui/toolbar-divider";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { twinSuffix } from "@/core/project-tree/tree-view";
import { useClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { type EntryAction, useEntryMenu } from "../context/ContextEntryActions";
import { fileKindIcon } from "../context/context-file-icon";
import { documentPlace } from "../context/context-schemes";
import { EntryDestinationPicker } from "../context/EntryDestinationPicker";
import { type DragEntry, entryKey, LIVE_VIEW } from "../context/entry-drag/entry";
import {
  EntrySelectionProvider,
  type SelectionSource,
  useEntrySelection,
} from "../context/entry-drag/selection";
import { useEntryRow } from "../context/entry-drag/use-entry-row";
import { fileSuggestion, matchFileSuggestions } from "../context/file-suggestions/file-suggestions";
import { useDeleteContextEntries } from "../context/use-delete-context-entries";
import { projectAddressHref } from "../routing/project-address";
import {
  BrowseColumnBar,
  BrowseColumnButton,
  type ColumnSort,
  compareBrowseNames,
  SideExplorerBreadcrumbs,
  SideExplorerHeader,
  SideExplorerList,
  toggleBrowseSort,
  useSideExplorer,
} from "./SideExplorer";

const RECENT_LIMIT = 8;
const FIND_LIMIT = 24;
const FIND_SCHEMES: readonly ProjectContextTreeScheme[] = ["space", "home"];
const MOVE_DELETE: readonly EntryAction[] = ["move", "delete"];
const NONE: readonly EntryAction[] = [];

type RecentSort = ColumnSort<"opened" | "name">;
const DEFAULT_RECENT_SORT: RecentSort = { by: "opened", dir: "desc" };

function recentDocumentHref(item: AccountRecentItem, projectId: string | undefined): string | null {
  if (!projectId || item.address.kind !== "document") return null;
  const path = readableRecentPath(item.address.path);
  if (!path) return null;
  return projectAddressHref({
    projectId,
    destination: {
      kind: "document",
      scheme: item.address.scheme,
      path,
    },
  });
}

export function DocumentChoices({
  projectId,
  current,
  choose,
  onNewDocument,
  editableOnly = true,
  showOpenTabs = true,
  recentLinks = false,
  folderId,
  onNavigateFolder,
  toolbarLeading,
  contentClassName,
  notice,
}: {
  projectId: string;
  current: string | null;
  choose: (documentId: string) => void;
  onNewDocument?: () => void;
  editableOnly?: boolean;
  showOpenTabs?: boolean;
  recentLinks?: boolean;
  folderId?: string | null;
  onNavigateFolder?: (folderId: string | null) => void;
  toolbarLeading?: ReactNode;
  contentClassName?: string;
  notice?: ReactNode;
}) {
  const explorer = useSideExplorer({ projectId, folderId, onNavigateFolder, editableOnly });
  const inFolder = explorer.folder !== null;
  const { lanes } = useLiveTabs();
  const openTabs = lanes.document.tabs;
  const project = useProject(projectId);
  const recent = useRecentDocuments(projectId);
  const deleteEntries = useDeleteContextEntries(projectId, "main", LIVE_VERSION);
  const now = useClock(60_000);
  const trees = useProjectTreeViews(projectId, FIND_SCHEMES, {});
  const listState = FIND_SCHEMES.some((scheme) => trees[scheme].isError && !trees[scheme].tree)
    ? "failed"
    : FIND_SCHEMES.some((scheme) => !trees[scheme].tree)
      ? "loading"
      : "ready";
  const [query, setQuery] = useState("");
  const [recentSort, setRecentSort] = useState<RecentSort>(DEFAULT_RECENT_SORT);
  const showColumns = Boolean(toolbarLeading);
  const search = query.trim();
  const found = search
    ? matchFileSuggestions(
        FIND_SCHEMES.flatMap((scheme) =>
          (trees[scheme].tree?.files() ?? []).flatMap((file) =>
            (!editableOnly || file.editable) && searchableProsePath(file.path)
              ? [fileSuggestion(scheme, file)]
              : [],
          ),
        ),
        query,
      ).slice(0, FIND_LIMIT)
    : [];
  const tabs = showOpenTabs
    ? openTabs.filter(
        ({ document }) => !editableOnly || document.kind === "new" || document.editable,
      )
    : [];
  const recents = useMemo(() => {
    const openIds = new Set(tabs.map((tab) => tab.document.documentId));
    const filtered = recent.documents
      .filter((item) => !openIds.has(item.documentId) && (!editableOnly || item.editable))
      .slice(0, RECENT_LIMIT);
    if (!showColumns) return filtered;
    const sign = recentSort.dir === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (recentSort.by === "name") {
        return sign * compareBrowseNames(a.name, b.name);
      }
      const ta = Date.parse(a.openedAt);
      const tb = Date.parse(b.openedAt);
      if (ta !== tb) return sign * (ta - tb);
      return compareBrowseNames(a.name, b.name);
    });
  }, [editableOnly, recent.documents, recentSort, showColumns, tabs]);
  const row = (
    documentId: string,
    name: string,
    options: { detail?: string | null; meta?: string; suffix?: string } = {},
  ) => {
    const Icon = fileKindIcon(name);
    return (
      <li key={documentId}>
        <ListRow
          density="menu"
          current={documentId === current}
          onOpen={() => choose(documentId)}
          leading={<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          title={name}
          suffix={options.suffix}
          detail={options.detail}
          meta={options.meta}
        />
      </li>
    );
  };
  const submitSearch = () => {
    const first = found[0];
    if (first) choose(first.entryId);
  };
  const results = (
    <PickerResults bound="fill">
      {search ? (
        <PickerSection
          label={t`Results`}
          state={
            found.length === 0 ? (
              <ListLine density="menu" iconSlot status={listState === "loading"}>
                {listState === "loading" ? (
                  <Trans>Loading…</Trans>
                ) : listState === "failed" ? (
                  <Trans>Couldn't load documents.</Trans>
                ) : (
                  <Trans>No documents match “{search}”.</Trans>
                )}
              </ListLine>
            ) : undefined
          }
        >
          {found.map((file) =>
            row(file.entryId, file.name, {
              meta: documentPlace(file.scheme, file.path) ?? undefined,
              suffix: file.suffix,
            }),
          )}
        </PickerSection>
      ) : (
        <>
          {!inFolder && tabs.length > 0 ? (
            <PickerSection>
              {tabs.map(({ document }) =>
                row(document.documentId, document.name, {
                  detail:
                    document.kind === "new"
                      ? undefined
                      : documentPlace(document.scheme, document.path),
                  suffix: document.kind === "new" ? undefined : twinSuffix(document.path),
                }),
              )}
            </PickerSection>
          ) : null}
          <SideExplorerList
            explorer={explorer}
            current={current}
            onPick={choose}
            showColumns={showColumns}
          />
          {!inFolder &&
          (recents.length > 0 || recent.status === "loading" || recent.status === "error") ? (
            <PickerSection
              label={t`Recently opened`}
              state={
                recents.length === 0 && recent.status === "loading" ? (
                  <ListLine density="menu" iconSlot status>
                    <Trans>Loading…</Trans>
                  </ListLine>
                ) : recents.length === 0 && recent.status === "error" ? (
                  <InlineErrorRow
                    message={<Trans>Couldn't load recent documents.</Trans>}
                    onRetry={recent.refetch}
                  />
                ) : showColumns && recents.length > 0 ? (
                  <BrowseColumnBar>
                    <BrowseColumnButton
                      align="left"
                      active={recentSort.by === "name"}
                      dir={recentSort.dir}
                      onClick={() => setRecentSort((prev) => toggleBrowseSort(prev, "name", "asc"))}
                    >
                      <Trans>Name</Trans>
                    </BrowseColumnButton>
                    <BrowseColumnButton
                      active={recentSort.by === "opened"}
                      dir={recentSort.dir}
                      onClick={() =>
                        setRecentSort((prev) => toggleBrowseSort(prev, "opened", "desc"))
                      }
                      className="w-24"
                    >
                      <Trans>Opened</Trans>
                    </BrowseColumnButton>
                  </BrowseColumnBar>
                ) : undefined
              }
            >
              <RecentChoiceSelection recents={recents} current={current}>
                {recents.map((item) => (
                  <RecentChoiceRow
                    key={item.documentId}
                    item={item}
                    current={item.documentId === current}
                    now={now}
                    projectId={project?.id}
                    linkable={recentLinks}
                    showColumns={showColumns}
                    onChoose={choose}
                    onDelete={deleteEntries}
                  />
                ))}
              </RecentChoiceSelection>
            </PickerSection>
          ) : null}
        </>
      )}
    </PickerResults>
  );
  if (!toolbarLeading) {
    return (
      <Picker label={t`Documents`}>
        {!search ? <SideExplorerHeader explorer={explorer} /> : null}
        <PickerSearch
          value={query}
          onChange={setQuery}
          onSubmit={submitSearch}
          label={t`Find a document`}
          action={
            onNewDocument ? (
              <IconButton
                variant="default"
                size="sm"
                label={t`New document`}
                onClick={onNewDocument}
                className="shrink-0"
              >
                <FilePlus aria-hidden />
              </IconButton>
            ) : null
          }
        />
        {results}
      </Picker>
    );
  }
  return (
    <Picker label={t`Documents`} className="gap-0">
      <div className="@container flex min-h-8 shrink-0 items-center gap-1 px-3 coarse:min-h-11">
        {toolbarLeading}
        <ToolbarDivider />
        <SideExplorerBreadcrumbs explorer={explorer} showRoot />
        <div className="ml-auto flex shrink-0 items-center gap-1 pl-2">
          <SearchField
            size="xs"
            listItem
            value={query}
            onChange={setQuery}
            onSubmit={submitSearch}
            label={t`Find a document`}
            placeholder={t`Find`}
            className="w-24 @md:w-52"
          />
          {onNewDocument ? (
            <IconButton
              variant="ghost"
              size="xs"
              label={t`New document`}
              onClick={onNewDocument}
              className="shrink-0"
            >
              <FilePlus aria-hidden />
            </IconButton>
          ) : null}
        </div>
      </div>
      <div
        className={cn(
          "@container flex min-h-0 min-w-0 flex-1 flex-col px-2 pt-0 pb-2",
          contentClassName,
        )}
      >
        {notice}
        {results}
      </div>
    </Picker>
  );
}

function RecentChoiceSelection({
  recents,
  current,
  children,
}: {
  recents: readonly AccountRecentItem[];
  current: string | null;
  children: ReactNode;
}) {
  const selection = useEntrySelection();
  const registerSource = selection.registerSource;
  const dataRef = useRef({ recents, current });
  dataRef.current = { recents, current };
  useEffect(() => {
    const toEntry = (item: AccountRecentItem): DragEntry => ({
      ref: { kind: "file", id: item.documentId },
      name: item.name,
      kind: "document",
      view: LIVE_VIEW,
    });
    const find = (key: string) =>
      dataRef.current.recents.find(
        (item) => entryKey({ kind: "file", id: item.documentId }) === key,
      ) ?? null;
    const source: SelectionSource = {
      order: () =>
        dataRef.current.recents.map((item) => entryKey({ kind: "file", id: item.documentId })),
      entry(key) {
        const hit = find(key);
        if (!hit) return null;
        return { entry: toEntry(hit), active: hit.documentId === dataRef.current.current };
      },
      grant(key) {
        const hit = find(key);
        if (!hit) return null;
        const address = hit.address.kind === "document" ? hit.address : null;
        return {
          entry: toEntry(hit),
          grants: address && address.scheme !== "scratch" ? ["move", "delete"] : [],
          list: address?.scheme === "home" ? "account" : "project",
        };
      },
      openKey() {
        const cur = dataRef.current.current;
        if (!cur) return null;
        return dataRef.current.recents.some((item) => item.documentId === cur)
          ? entryKey({ kind: "file", id: cur })
          : null;
      },
    };
    return registerSource(source);
  }, [registerSource]);
  return <EntrySelectionProvider selection={selection}>{children}</EntrySelectionProvider>;
}

function RecentChoiceRow({
  item,
  current,
  now,
  projectId,
  linkable,
  showColumns = false,
  onChoose,
  onDelete,
}: {
  item: AccountRecentItem;
  current: boolean;
  now: number;
  projectId: string | undefined;
  linkable: boolean;
  showColumns?: boolean;
  onChoose: (documentId: string) => void;
  onDelete: (entries: readonly DragEntry[]) => void;
}) {
  const href = linkable ? recentDocumentHref(item, projectId) : null;
  const address = item.address.kind === "document" ? item.address : null;
  const entry = useMemo<DragEntry>(
    () => ({
      ref: { kind: "file", id: item.documentId },
      name: item.name,
      kind: "document",
      view: LIVE_VIEW,
    }),
    [item.documentId, item.name],
  );
  const row = useEntryRow(entry, {
    draggable: address !== null,
    source: "reference",
  });
  const actions = address && address.scheme !== "scratch" ? MOVE_DELETE : NONE;
  const [picking, setPicking] = useState<{
    action: "move" | "copy";
    rows: readonly DragEntry[];
  } | null>(null);
  const menu = useEntryMenu(entry, actions, (action, selection) => {
    if (action === "delete") onDelete(selection ?? [entry]);
    else if (action === "move" || action === "copy")
      setPicking({ action, rows: selection ?? [entry] });
  });
  const Icon = fileKindIcon(item.name);
  const { "aria-pressed": _pressed, ...selectionProps } = row.rowProps;
  const place = address ? documentPlace(address.scheme, address.path) : null;
  const elapsed = formatElapsed(item.openedAt, now);
  const rowNode = (
    <ListRow
      density="menu"
      href={href ?? undefined}
      current={current}
      selected={row.selected}
      controlProps={selectionProps}
      onOpen={() => onChoose(item.documentId)}
      leading={<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      title={item.name}
      suffix={address ? twinSuffix(address.path) : undefined}
      trailing={
        showColumns ? (
          <span className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            {place ? (
              <span className="hidden max-w-64 truncate text-right @md:inline-block">{place}</span>
            ) : null}
            <span className="inline-block w-24 truncate text-right tabular-nums">{elapsed}</span>
          </span>
        ) : undefined
      }
      meta={
        showColumns ? undefined : place ? (
          <span className="inline-flex max-w-full min-w-0 items-baseline gap-1">
            <span className="min-w-0 truncate">{place}</span>
            <span aria-hidden className="shrink-0">
              ·
            </span>
            <span aria-hidden className="shrink-0 tabular-nums">
              {elapsed}
            </span>
          </span>
        ) : (
          elapsed
        )
      }
    />
  );
  const listRow = menu ? (
    <RowContextMenu menu={menu}>
      <div>{rowNode}</div>
    </RowContextMenu>
  ) : (
    rowNode
  );
  return (
    <li>
      {address && projectId ? (
        <EntryDestinationPicker
          projectId={projectId}
          action={picking?.action ?? "move"}
          from={{ scheme: address.scheme, owner: {} }}
          entry={{ id: item.documentId, name: item.name, path: address.path, kind: "file" }}
          selection={picking?.rows}
          open={picking !== null}
          onOpenChange={(open) => !open && setPicking(null)}
        >
          {listRow}
        </EntryDestinationPicker>
      ) : (
        listRow
      )}
    </li>
  );
}
