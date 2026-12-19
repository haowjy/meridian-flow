import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { searchableProsePath } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme, TreeListRef } from "@meridian/contracts/protocol";
import { entryTitle, shownTitle } from "@meridian/contracts/protocol";
import { FilePlus, Search } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Lane } from "@/client/project-shell/main-tabs";
import { useProject } from "@/client/query/useProjectList";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { useRecentDocuments } from "@/client/query/useRecentDocuments";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import { type AccountRecentItem, readableRecentPath } from "@/client/recents";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { Picker, PickerResults, PickerSearch, PickerSection } from "@/components/ui/picker";
import { SearchField } from "@/components/ui/search-field";
import { ToolbarDivider } from "@/components/ui/toolbar-divider";
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { type TreeFile, twinSuffix } from "@/core/project-tree/tree-view";
import { useClock } from "@/hooks/use-clock";
import { formatElapsed } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { type EntryAction, useEntryMenu } from "../context/ContextEntryActions";
import { fileKindIcon } from "../context/context-file-icon";
import { documentPlace, mountLabel } from "../context/context-schemes";
import { EntryDestinationPicker } from "../context/EntryDestinationPicker";
import { EntryRenameRow } from "../context/EntryRenameRow";
import { type DragEntry, entryKey, LIVE_VIEW } from "../context/entry-drag/entry";
import {
  EntrySelectionProvider,
  type SelectionSource,
  useEntrySelection,
} from "../context/entry-drag/selection";
import { useEntryRow } from "../context/entry-drag/use-entry-row";
import { fileSuggestion, matchFileSuggestions } from "../context/file-suggestions/file-suggestions";
import { useDeleteContextEntries } from "../context/use-delete-context-entries";
import type { ProjectMenuFolder } from "../context/use-project-menu-source";
import { projectAddressHref } from "../routing/project-address";
import { type SpaceKeys, useSpaceKeys } from "../routing/space-keys";
import {
  BrowseColumnBar,
  BrowseColumnButton,
  type ColumnSort,
  compareBrowseNames,
  SideExplorerBreadcrumbs,
  SideExplorerHeader,
  SideExplorerList,
  toggleBrowseSort,
  useBrowseList,
  useSideExplorer,
} from "./SideExplorer";

const RECENT_LIMIT = 8;
const FIND_LIMIT = 24;
const FIND_SCHEMES: readonly ProjectContextTreeScheme[] = ["space", "home"];
const RECENT_ACTIONS: readonly EntryAction[] = ["rename", "move", "delete"];
const MOVE_DELETE: readonly EntryAction[] = ["move", "delete"];
const NONE: readonly EntryAction[] = [];

type RecentSort = ColumnSort<"opened" | "name">;
const DEFAULT_RECENT_SORT: RecentSort = { by: "opened", dir: "desc" };

function recentDocumentHref(
  item: AccountRecentItem,
  projectId: string | undefined,
  keys: SpaceKeys,
): string | null {
  if (!projectId || item.address.kind !== "document") return null;
  const path = readableRecentPath(item.address.path);
  if (!path) return null;
  return projectAddressHref(
    {
      projectId,
      destination: {
        kind: "document",
        scheme: item.address.scheme,
        path,
      },
    },
    keys,
  );
}

export function DocumentChoices({
  projectId,
  current,
  choose,
  onNewDocument,
  editableOnly = true,
  openTabs = [],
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
  onNewDocument?: (folder?: ProjectMenuFolder | null) => void;
  editableOnly?: boolean;
  openTabs?: Lane<"document">["tabs"];
  recentLinks?: boolean;
  folderId?: string | null;
  onNavigateFolder?: (folderId: string | null) => void;
  toolbarLeading?: ReactNode;
  contentClassName?: string;
  notice?: ReactNode;
}) {
  const explorer = useSideExplorer({ projectId, folderId, onNavigateFolder, editableOnly });
  const inFolder = explorer.folder !== null;
  const canCreateHere = !inFolder || Boolean(explorer.folderTarget?.writable);
  const createHere =
    onNewDocument && canCreateHere ? () => onNewDocument(explorer.folderTarget) : undefined;
  const project = useProject(projectId);
  const { resolveMount } = useSpaceMounts(projectId);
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
  const [searchOpen, setSearchOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const [recentSort, setRecentSort] = useState<RecentSort>(DEFAULT_RECENT_SORT);
  const showColumns = Boolean(toolbarLeading);
  const search = query.trim();
  const browseSearching = showColumns && searchOpen;
  const browse = useBrowseList(explorer, {
    showColumns,
    search: browseSearching ? query : null,
    editableOnly,
  });
  const currentFolderId = explorer.folder?.id ?? null;
  useEffect(() => {
    setSearchOpen(false);
    setQuery("");
  }, [currentFolderId]);
  const openSearch = () => {
    setSearchOpen(true);
    requestAnimationFrame(() => searchInputRef.current?.focus());
  };
  const closeSearch = () => {
    setQuery("");
    setSearchOpen(false);
    requestAnimationFrame(() => searchTriggerRef.current?.focus());
  };
  const found =
    !showColumns && search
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
  const tabs = openTabs.filter(
    ({ document }) => !editableOnly || document.kind === "new" || document.editable,
  );
  const openIds = new Set(tabs.map((tab) => tab.document.documentId));
  const recentTreeFile = (item: AccountRecentItem): TreeFile | null => {
    if (item.address.kind !== "document") return null;
    const { scheme } = item.address;
    if (scheme !== "space" && scheme !== "home") return null;
    return trees[scheme].tree?.findDocument(item.documentId) ?? null;
  };
  const recentTitle = (item: AccountRecentItem, live = recentTreeFile(item)): string =>
    live ? entryTitle(live) : shownTitle(item.name, "unknown");
  const recents = recent.documents
    .filter((item) => !openIds.has(item.documentId) && (!editableOnly || item.editable))
    .slice(0, RECENT_LIMIT);
  if (showColumns) {
    const sign = recentSort.dir === "asc" ? 1 : -1;
    recents.sort((a, b) => {
      const byName = compareBrowseNames(recentTitle(a), recentTitle(b));
      if (recentSort.by === "name") return sign * byName;
      const opened = Date.parse(a.openedAt) - Date.parse(b.openedAt);
      return opened !== 0 ? sign * opened : byName;
    });
  }
  const recentFile = (item: AccountRecentItem) => {
    const scheme = item.address.kind === "document" ? item.address.scheme : null;
    const tree = scheme === "space" || scheme === "home" ? trees[scheme].tree : undefined;
    const file = tree?.findDocument(item.documentId);
    return file && tree ? { file, list: tree.list } : null;
  };
  const row = (
    documentId: string,
    entry: { name: string; filetype?: string },
    options: { detail?: string | null; meta?: string; suffix?: string } = {},
  ) => {
    const Icon = fileKindIcon(entry);
    return (
      <li key={documentId}>
        <ListRow
          density="menu"
          current={documentId === current}
          onOpen={() => choose(documentId)}
          leading={<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
          title={entryTitle(entry)}
          suffix={options.suffix}
          detail={options.detail}
          meta={options.meta}
        />
      </li>
    );
  };
  const submitSearch = () => {
    if (showColumns) {
      const first = browse.rows[0];
      if (!first) return;
      if (first.node.folder) explorer.jumpAndFocus(first.node.id);
      else choose(first.node.documentId ?? first.node.id);
      return;
    }
    const first = found[0];
    if (first) choose(first.entryId);
  };
  const results = (
    <PickerResults bound="fill">
      {!showColumns && search ? (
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
            row(file.entryId, file, {
              meta: documentPlace(file.scheme, file.path) ?? undefined,
              suffix: file.suffix,
            }),
          )}
        </PickerSection>
      ) : (
        <>
          {!inFolder && !browseSearching && tabs.length > 0 ? (
            <PickerSection>
              {tabs.map(({ document }) =>
                row(document.documentId, document, {
                  detail:
                    document.kind === "new"
                      ? undefined
                      : documentPlace(
                          document.scheme,
                          document.path,
                          mountLabel(document.mountAlias, resolveMount),
                        ),
                  suffix: document.kind === "new" ? undefined : twinSuffix(document.path),
                }),
              )}
            </PickerSection>
          ) : null}
          <SideExplorerList
            explorer={explorer}
            current={current}
            onPick={choose}
            list={browse}
            showColumns={showColumns}
          />
          {!inFolder &&
          !browseSearching &&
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
                    <span className="w-6 shrink-0" aria-hidden />
                  </BrowseColumnBar>
                ) : undefined
              }
            >
              <RecentChoiceSelection recents={recents} titleOf={recentTitle} current={current}>
                {recents.map((item) => (
                  <RecentChoiceRow
                    key={item.documentId}
                    item={item}
                    live={recentTreeFile(item)}
                    current={item.documentId === current}
                    now={now}
                    projectId={project?.id}
                    linkable={recentLinks}
                    showColumns={showColumns}
                    treeFile={recentFile(item)}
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
            createHere ? (
              <IconButton
                variant="default"
                size="sm"
                label={t`New document`}
                onClick={createHere}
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
        <div className={cn("min-w-0 flex-1 items-center", searchOpen ? "hidden @md:flex" : "flex")}>
          <SideExplorerBreadcrumbs explorer={explorer} showRoot />
        </div>
        <div
          className={cn(
            "flex items-center gap-1",
            searchOpen
              ? "min-w-0 flex-1 @md:ml-auto @md:flex-none @md:pl-2"
              : "ml-auto shrink-0 pl-2",
          )}
        >
          {searchOpen ? (
            <SearchField
              ref={searchInputRef}
              size="xs"
              listItem
              value={query}
              onChange={setQuery}
              onSubmit={submitSearch}
              onDismiss={closeSearch}
              label={t`Find a document`}
              placeholder={t`Find a document`}
              className="min-w-0 flex-1 @md:w-56 @md:flex-none"
            />
          ) : (
            <IconButton
              ref={searchTriggerRef}
              variant="ghost"
              size="xs"
              label={t`Find a document`}
              onClick={openSearch}
              className="shrink-0"
            >
              <Search aria-hidden />
            </IconButton>
          )}
          {createHere ? (
            <IconButton
              variant="ghost"
              size="xs"
              label={t`New document`}
              onClick={createHere}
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
  titleOf,
  current,
  children,
}: {
  recents: readonly AccountRecentItem[];
  titleOf: (item: AccountRecentItem) => string;
  current: string | null;
  children: ReactNode;
}) {
  const selection = useEntrySelection();
  const registerSource = selection.registerSource;
  const dataRef = useRef({ recents, titleOf, current });
  dataRef.current = { recents, titleOf, current };
  useEffect(() => {
    const toEntry = (item: AccountRecentItem): DragEntry => ({
      ref: { kind: "file", id: item.documentId },
      name: dataRef.current.titleOf(item),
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
  live,
  current,
  now,
  projectId,
  linkable,
  showColumns = false,
  treeFile,
  onChoose,
  onDelete,
}: {
  item: AccountRecentItem;
  live: TreeFile | null;
  current: boolean;
  now: number;
  projectId: string | undefined;
  linkable: boolean;
  showColumns?: boolean;
  treeFile: { file: TreeFile; list: TreeListRef | undefined } | null;
  onChoose: (documentId: string) => void;
  onDelete: (entries: readonly DragEntry[]) => void;
}) {
  const keys = useSpaceKeys();
  const href = linkable ? recentDocumentHref(item, projectId, keys) : null;
  const address = item.address.kind === "document" ? item.address : null;
  const title = live ? entryTitle(live) : shownTitle(item.name, "unknown");
  const entry = useMemo<DragEntry>(
    () => ({
      ref: { kind: "file", id: item.documentId },
      name: title,
      kind: "document",
      view: LIVE_VIEW,
    }),
    [item.documentId, title],
  );
  const row = useEntryRow(entry, {
    draggable: address !== null,
    source: "reference",
  });
  const actions =
    address && address.scheme !== "scratch" ? (treeFile ? RECENT_ACTIONS : MOVE_DELETE) : NONE;
  const [renaming, setRenaming] = useState(false);
  const [picking, setPicking] = useState<{
    action: "move" | "copy";
    rows: readonly DragEntry[];
  } | null>(null);
  const menu = useEntryMenu(entry, actions, (action, selection) => {
    if (action === "rename") setRenaming(true);
    else if (action === "delete") onDelete(selection ?? [entry]);
    else if (action === "move" || action === "copy")
      setPicking({ action, rows: selection ?? [entry] });
  });
  const Icon = fileKindIcon(live ?? item.name);
  if (renaming && projectId && treeFile) {
    return (
      <li>
        <EntryRenameRow
          options={{
            projectId,
            entryId: treeFile.file.entryId,
            entry: treeFile.file,
            kind: "file",
            list: treeFile.list,
            onDone: () => setRenaming(false),
          }}
          icon={Icon}
        />
      </li>
    );
  }
  const { "aria-pressed": _pressed, ...selectionProps } = row.rowProps;
  const place = address ? documentPlace(address.scheme, address.path) : null;
  const elapsed = formatElapsed(item.openedAt, now);
  const listRow = (
    <ListRow
      density="menu"
      href={href ?? undefined}
      current={current}
      selected={row.selected}
      controlProps={selectionProps}
      onOpen={() => onChoose(item.documentId)}
      leading={<Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      title={title}
      suffix={address ? twinSuffix(address.path) : undefined}
      accessory={
        showColumns ? (
          <span className="flex shrink-0 items-center gap-2 pr-1 text-xs text-muted-foreground">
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
      menu={menu}
      revealActions
    />
  );
  return (
    <li>
      {address && projectId ? (
        <EntryDestinationPicker
          projectId={projectId}
          action={picking?.action ?? "move"}
          from={{ scheme: address.scheme, owner: {} }}
          entry={{ id: item.documentId, name: title, path: address.path, kind: "file" }}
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
