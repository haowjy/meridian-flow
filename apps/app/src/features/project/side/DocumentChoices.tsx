import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { FilePlus } from "lucide-react";
import { type ReactNode, type Ref, useState } from "react";
import { useLiveTabs } from "@/client/project-shell/live-tabs";
import { useProjectTreeViews } from "@/client/query/useProjectTree";
import { useRecentDocuments } from "@/client/query/useRecentDocuments";
import { IconButton } from "@/components/ui/icon-button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { Picker, PickerResults, PickerSearch, PickerSection } from "@/components/ui/picker";
import { twinSuffix } from "@/core/project-tree/tree-view";
import { useClock } from "@/hooks/use-clock";
import { fileKindIcon } from "../context/context-file-icon";
import { documentPlace } from "../context/context-schemes";
import { fileSuggestion, matchFileSuggestions } from "../context/file-suggestions/file-suggestions";
import { relativeTime } from "../relative-time";
import { SideExplorer } from "./SideExplorer";
import type { BrowseFolderTarget } from "./SideView";

const RECENT_LIMIT = 8;
const FIND_LIMIT = 24;
const FIND_SCHEMES: readonly ProjectContextTreeScheme[] = ["manuscript", "kb", "user", "unfiled"];

export function DocumentChoices({
  projectId,
  current,
  choose,
  lead,
  onNewDocument,
  editableOnly = true,
  showOpenTabs = true,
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
  searchRef?: Ref<HTMLInputElement>;
  targetFolder?: BrowseFolderTarget | null;
}) {
  const [inFolder, setInFolder] = useState(false);
  const { lanes } = useLiveTabs();
  const openTabs = lanes.document.tabs;
  const recent = useRecentDocuments(projectId);
  const now = useClock(60_000);
  const trees = useProjectTreeViews(projectId, FIND_SCHEMES, {});
  const listState = FIND_SCHEMES.some((scheme) => trees[scheme].isError && !trees[scheme].tree)
    ? "failed"
    : FIND_SCHEMES.some((scheme) => !trees[scheme].tree)
      ? "loading"
      : "ready";
  const [query, setQuery] = useState("");
  const search = query.trim();
  const found = search
    ? matchFileSuggestions(
        FIND_SCHEMES.flatMap((scheme) =>
          (trees[scheme].tree?.files() ?? []).flatMap((file) =>
            !editableOnly || file.editable ? [fileSuggestion(scheme, file)] : [],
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
          ) : undefined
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
                detail: documentPlace(file.scheme, file.path),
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
                    <ListLine density="menu" iconSlot>
                      <Trans>Couldn't load recent documents.</Trans>
                    </ListLine>
                  ) : undefined
                }
              >
                {recents.map((item) =>
                  row(item.documentId, item.name, {
                    detail:
                      item.address.kind === "document"
                        ? documentPlace(item.address.scheme, item.address.path)
                        : null,
                    meta: relativeTime(item.openedAt, now),
                    suffix:
                      item.address.kind === "document" ? twinSuffix(item.address.path) : undefined,
                  }),
                )}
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
