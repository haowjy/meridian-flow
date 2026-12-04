import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { searchableProsePath } from "@meridian/contracts/address";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { FilePlus } from "lucide-react";
import { type ReactNode, type Ref, useMemo, useState } from "react";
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
import { LIVE_VERSION } from "@/core/project-tree/tree-version";
import { twinSuffix } from "@/core/project-tree/tree-view";
import { useClock } from "@/hooks/use-clock";
import { type EntryAction, useEntryMenu } from "../context/ContextEntryActions";
import { fileKindIcon } from "../context/context-file-icon";
import { documentPlace } from "../context/context-schemes";
import { EntryDestinationPicker } from "../context/EntryDestinationPicker";
import { type DragEntry, LIVE_VIEW } from "../context/entry-drag/entry";
import { EntrySelectionProvider, useEntrySelection } from "../context/entry-drag/selection";
import { useEntryRow } from "../context/entry-drag/use-entry-row";
import { fileSuggestion, matchFileSuggestions } from "../context/file-suggestions/file-suggestions";
import { IncludeNotesToggle } from "../context/file-suggestions/IncludeNotesToggle";
import { useDeleteContextEntries } from "../context/use-delete-context-entries";
import { relativeTime } from "../relative-time";
import { projectAddressHref } from "../routing/project-address";
import { SideExplorer } from "./SideExplorer";
import type { BrowseFolderTarget } from "./SideView";

const RECENT_LIMIT = 8;
const FIND_LIMIT = 24;
const FIND_SCHEMES: readonly ProjectContextTreeScheme[] = ["space", "home"];
const MOVE_DELETE: readonly EntryAction[] = ["move", "delete"];
const NONE: readonly EntryAction[] = [];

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
  lead,
  onNewDocument,
  editableOnly = true,
  showOpenTabs = true,
  recentLinks = false,
  searchRef,
  targetFolder,
}: {
  projectId: string;
  current: string | null;
  choose: (documentId: string) => void;
  lead?: ReactNode;
  onNewDocument?: () => void;
  editableOnly?: boolean;
  showOpenTabs?: boolean;
  recentLinks?: boolean;
  searchRef?: Ref<HTMLInputElement>;
  targetFolder?: BrowseFolderTarget | null;
}) {
  const [inFolder, setInFolder] = useState(false);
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
  const [includeNotes, setIncludeNotes] = useState(false);
  const search = query.trim();
  const found = search
    ? matchFileSuggestions(
        FIND_SCHEMES.flatMap((scheme) =>
          (trees[scheme].tree?.files() ?? []).flatMap((file) =>
            (!editableOnly || file.editable) && searchableProsePath(file.path, includeNotes)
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
  const openIds = new Set(tabs.map((tab) => tab.document.documentId));
  const recents = recent.documents
    .filter((item) => !openIds.has(item.documentId) && (!editableOnly || item.editable))
    .slice(0, RECENT_LIMIT);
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
  return (
    <Picker label={t`Documents`}>
      <PickerSearch
        ref={searchRef}
        value={query}
        onChange={setQuery}
        onSubmit={() => {
          const first = found[0];
          if (first) choose(first.entryId);
        }}
        label={t`Find a document`}
        action={
          <>
            <IncludeNotesToggle checked={includeNotes} onChange={setIncludeNotes} />
            {onNewDocument ? (
              <IconButton
                variant="default"
                size="sm"
                label={t`New document`}
                onClick={onNewDocument}
                className="shrink-0"
              >
                <FilePlus aria-hidden />
              </IconButton>
            ) : null}
          </>
        }
      />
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
            {inFolder ? null : lead}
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
                  ) : undefined
                }
              >
                <RecentChoiceSelection>
                  {recents.map((item) => (
                    <RecentChoiceRow
                      key={item.documentId}
                      item={item}
                      current={item.documentId === current}
                      now={now}
                      projectId={project?.id}
                      linkable={recentLinks}
                      onChoose={choose}
                      onDelete={deleteEntries}
                    />
                  ))}
                </RecentChoiceSelection>
              </PickerSection>
            ) : null}
            <SideExplorer
              label={t`Files`}
              projectId={projectId}
              current={current}
              onPick={choose}
              targetFolder={targetFolder}
              onFolderChange={setInFolder}
              editableOnly={editableOnly}
            />
          </>
        )}
      </PickerResults>
    </Picker>
  );
}

function RecentChoiceSelection({ children }: { children: ReactNode }) {
  const selection = useEntrySelection();
  return <EntrySelectionProvider selection={selection}>{children}</EntrySelectionProvider>;
}

function RecentChoiceRow({
  item,
  current,
  now,
  projectId,
  linkable,
  onChoose,
  onDelete,
}: {
  item: AccountRecentItem;
  current: boolean;
  now: number;
  projectId: string | undefined;
  linkable: boolean;
  onChoose: (documentId: string) => void;
  onDelete: (entries: readonly DragEntry[]) => void;
}) {
  const href = linkable ? recentDocumentHref(item, projectId) : null;
  const address = item.address.kind === "document" ? item.address : null;
  const entry = useMemo<DragEntry>(
    () => ({ ref: { kind: "file", id: item.documentId }, name: item.name, view: LIVE_VIEW }),
    [item.documentId, item.name],
  );
  const row = useEntryRow(entry, {
    active: current,
    draggable: address !== null,
    source: "reference",
  });
  const actions = address && address.scheme !== "scratch" ? MOVE_DELETE : NONE;
  const [picking, setPicking] = useState<{
    action: "move" | "copy";
    rows: readonly DragEntry[];
  } | null>(null);
  const menu = useEntryMenu(
    entry,
    actions,
    (action, selection) => {
      if (action === "delete") onDelete(selection ?? [entry]);
      else if (action === "move" || action === "copy")
        setPicking({ action, rows: selection ?? [entry] });
    },
    address?.scheme === "home" ? "account" : "project",
  );
  const Icon = fileKindIcon(item.name);
  const { "aria-pressed": _pressed, ...selectionProps } = row.rowProps;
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
      meta={
        address ? (
          <span className="inline-flex max-w-full min-w-0 items-baseline gap-1">
            <span className="min-w-0 truncate">{documentPlace(address.scheme, address.path)}</span>
            <span aria-hidden className="shrink-0">
              ·
            </span>
            <span aria-hidden className="shrink-0 tabular-nums">
              {relativeTime(item.openedAt, now)}
            </span>
          </span>
        ) : (
          relativeTime(item.openedAt, now)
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
