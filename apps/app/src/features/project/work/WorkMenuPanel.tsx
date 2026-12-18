import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ThreadListItem } from "@meridian/contracts/protocol";
import { isWorkArchived, type Work } from "@meridian/contracts/works";
import { ArchiveRestore, Circle, Layers, Plus, Settings } from "lucide-react";
import { type RefObject, useMemo, useRef, useState } from "react";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { WorkName } from "@/components/app/WorkName";
import { ListLine, ListRow } from "@/components/ui/list-row";
import {
  Picker,
  PickerResults,
  PickerSearch,
  PickerSection,
  PickerSeparator,
} from "@/components/ui/picker";
import type { ComposerToolbarControl } from "@/features/chat/composer/toolbar";
import { useWorkReviewCount } from "../tree-version";
import { useManageWorks } from "./ManageWorksDialog";

export type WorkChoice = { id: string; name: string; isNoWork?: boolean };

type WorkCatalogView =
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; works: Work[]; noWork: Work; refreshing: boolean };

function deriveWorkPickerViewModel(catalog: WorkCatalogView, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  const active =
    catalog.status === "ready"
      ? catalog.works
          .filter((work) => !isWorkArchived(work))
          .sort(
            (a, b) =>
              b.lastActivityAt.localeCompare(a.lastActivityAt) ||
              b.updatedAt.localeCompare(a.updatedAt),
          )
      : [];
  const works = needle
    ? active.filter((work) =>
        `${work.name} ${work.handle ?? ""} ${work.goal ?? ""}`.toLocaleLowerCase().includes(needle),
      )
    : active;
  return { ...catalog, query, activeCount: active.length, works };
}

function useWorkMenuModel(projectId: string, query: string) {
  const { works, noWork, status, isFetching, refetch } = useWorks(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const manageWorks = useManageWorks();
  const catalog: WorkCatalogView =
    status === "error"
      ? { status: "error", retry: refetch }
      : noWork
        ? { status: "ready", works: works ?? [], noWork, refreshing: isFetching }
        : { status: "loading" };
  return {
    view: deriveWorkPickerViewModel(catalog, query),
    canEditSpace,
    manageWorks,
  };
}

export function WorkMenuPanel({
  projectId,
  purposeLabel = t`Switch Work`,
  currentWorkId,
  onChoose,
  onClose,
  onManage,
  unarchiveAction,
}: {
  projectId: string;
  purposeLabel?: string;
  currentWorkId: string | null;
  onChoose: (work: WorkChoice) => void;
  onClose?: () => void;
  onManage?: () => void;
  unarchiveAction?: { label: string; onSelect: () => void } | null;
}) {
  const [query, setQuery] = useState("");
  const { view, canEditSpace, manageWorks } = useWorkMenuModel(projectId, query);
  const close = () => {
    onClose?.();
    setQuery("");
  };
  const manage = onManage ?? manageWorks?.open;
  return (
    <WorkMenuPanelView
      projectId={projectId}
      purposeLabel={purposeLabel}
      view={view}
      currentWorkId={currentWorkId}
      onQueryChange={setQuery}
      onChoose={(target) => {
        close();
        onChoose(target);
      }}
      onNewWork={
        canEditSpace && manageWorks
          ? () => {
              close();
              manageWorks.openCreate(onChoose);
            }
          : undefined
      }
      onManage={
        manage
          ? () => {
              close();
              manage();
            }
          : undefined
      }
      unarchiveAction={unarchiveAction}
    />
  );
}

export function useWorkToolbarPanel({
  projectId,
  ariaLabel,
  currentWorkId,
  onChoose,
}: {
  projectId: string;
  ariaLabel: string;
  currentWorkId: string | null;
  onChoose: (work: WorkChoice) => void;
}): ComposerToolbarControl["panel"] {
  const [query, setQuery] = useState("");
  const { view, canEditSpace, manageWorks } = useWorkMenuModel(projectId, query);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);

  return {
    ariaLabel,
    size: "catalog",
    focus: {
      pageId: view.status,
      repairRevision: [query, ...view.works.map(({ id }) => id)].join("\0"),
      candidates:
        view.status === "ready"
          ? [
              { key: "search", ref: searchRef },
              { key: `selected:${currentWorkId ?? "none"}`, ref: selectedRef },
              { key: `first:${view.works[0]?.id ?? "none"}`, ref: firstRef },
            ]
          : view.status === "error"
            ? [{ key: "retry", ref: retryRef }]
            : [],
      fallback: "content",
    },
    render: ({ terminalClose }) => {
      const close = () => {
        terminalClose();
        setQuery("");
      };
      return (
        <WorkMenuPanelView
          projectId={projectId}
          purposeLabel={ariaLabel}
          view={view}
          currentWorkId={currentWorkId}
          onQueryChange={setQuery}
          onChoose={(target) => {
            close();
            onChoose(target);
          }}
          onNewWork={
            canEditSpace && manageWorks
              ? () => {
                  close();
                  manageWorks.openCreate(onChoose);
                }
              : undefined
          }
          onManage={
            manageWorks
              ? () => {
                  close();
                  manageWorks.open();
                }
              : undefined
          }
          searchRef={searchRef}
          focusRefs={{ selected: selectedRef, first: firstRef, retry: retryRef }}
        />
      );
    },
  };
}

function WorkMenuPanelView({
  projectId,
  purposeLabel,
  view,
  currentWorkId,
  onQueryChange,
  onChoose,
  onNewWork,
  onManage,
  unarchiveAction,
  searchRef,
  focusRefs,
}: {
  projectId: string;
  purposeLabel: string;
  view: ReturnType<typeof deriveWorkPickerViewModel>;
  currentWorkId: string | null;
  onQueryChange: (query: string) => void;
  onChoose: (work: Work) => void;
  onNewWork?: () => void;
  onManage?: () => void;
  unarchiveAction?: { label: string; onSelect: () => void } | null;
  searchRef?: RefObject<HTMLInputElement | null>;
  focusRefs?: {
    selected: RefObject<HTMLButtonElement | null>;
    first: RefObject<HTMLButtonElement | null>;
    retry: RefObject<HTMLButtonElement | null>;
  };
}) {
  const { threads } = useProjectThreads(projectId);
  const needsYou = useMemo(() => countNeedsYou(threads), [threads]);
  const noneCurrent = view.status === "ready" && currentWorkId === view.noWork.id;
  const query = view.query.trim();
  const needle = query.toLocaleLowerCase();
  const noWorkLabel = t`Not in a Work`;
  const showNoWork =
    view.status === "ready" && (!needle || noWorkLabel.toLocaleLowerCase().includes(needle));
  const hasActions = Boolean(onNewWork || onManage);

  const pickFirstMatch = () => {
    if (view.status !== "ready") return;
    if (view.works[0]) {
      onChoose(view.works[0]);
      return;
    }
    if (showNoWork) onChoose(view.noWork);
  };

  return (
    <Picker label={purposeLabel} busy={view.status === "ready" && view.refreshing}>
      <PickerSearch
        ref={searchRef}
        value={view.query}
        disabled={view.status !== "ready"}
        onChange={onQueryChange}
        onSubmit={pickFirstMatch}
        count={view.status === "ready" ? view.activeCount : 0}
        label={t`Find a Work`}
      />
      <PickerResults>
        {unarchiveAction ? (
          <>
            <PickerSection>
              <li>
                <ListRow
                  density="menu"
                  leading={<ArchiveRestore aria-hidden className="text-muted-foreground" />}
                  onOpen={unarchiveAction.onSelect}
                  title={unarchiveAction.label}
                />
              </li>
            </PickerSection>
            <PickerSeparator />
          </>
        ) : null}
        {view.status === "loading" ? (
          <ListLine density="menu" status>
            <Trans>Loading Works…</Trans>
          </ListLine>
        ) : null}
        {view.status === "error" ? (
          <InlineErrorRow
            message={t`Couldn't load Works.`}
            onRetry={view.retry}
            retryRef={focusRefs?.retry}
          />
        ) : null}
        {showNoWork ? (
          <PickerSection>
            <li>
              <ListRow
                density="menu"
                ref={
                  noneCurrent
                    ? focusRefs?.selected
                    : !view.works.length
                      ? focusRefs?.first
                      : undefined
                }
                current={noneCurrent}
                leading={<Circle aria-hidden className="text-muted-foreground" />}
                onOpen={() => onChoose(view.noWork)}
                title={noWorkLabel}
              />
            </li>
          </PickerSection>
        ) : null}
        {showNoWork && view.works.length > 0 ? <PickerSeparator /> : null}
        {view.works.length > 0 ? (
          <PickerSection>
            {view.works.map((work) => {
              const current = work.id === currentWorkId;
              return (
                <li key={work.id}>
                  <ListRow
                    density="menu"
                    ref={
                      current
                        ? focusRefs?.selected
                        : work.id === view.works[0]?.id
                          ? focusRefs?.first
                          : undefined
                    }
                    current={current}
                    leading={<Layers aria-hidden className="text-muted-foreground" />}
                    onOpen={() => onChoose(work)}
                    title={<WorkName work={work} />}
                    meta={<WorkCountMeta work={work} needsYou={needsYou.get(work.id) ?? 0} />}
                  />
                </li>
              );
            })}
          </PickerSection>
        ) : null}
        {view.status === "ready" && query !== "" && !view.works.length && !showNoWork ? (
          <ListLine density="menu">
            <Trans>No Works match “{query}”.</Trans>
          </ListLine>
        ) : null}
      </PickerResults>
      {hasActions && view.status === "ready" ? (
        <div className="shrink-0">
          <PickerSeparator />
          <PickerSection>
            {onNewWork ? (
              <li>
                <ListRow
                  density="menu"
                  leading={<Plus aria-hidden className="text-muted-foreground" />}
                  onOpen={onNewWork}
                  title={<Trans>New Work</Trans>}
                />
              </li>
            ) : null}
            {onManage ? (
              <li>
                <ListRow
                  density="menu"
                  leading={<Settings aria-hidden className="text-muted-foreground" />}
                  onOpen={onManage}
                  title={<Trans>Manage Works…</Trans>}
                />
              </li>
            ) : null}
          </PickerSection>
        </div>
      ) : null}
    </Picker>
  );
}

function WorkCountMeta({ work, needsYou }: { work: Work; needsYou: number }) {
  const toReview = useWorkReviewCount(work);
  if (toReview === 0 && needsYou === 0) return null;
  const needsYouPhrase =
    needsYou > 0 ? plural(needsYou, { one: "# needs you", other: "# need you" }) : null;
  const reviewPhrase =
    toReview > 0
      ? plural(toReview, { one: "# change to review", other: "# changes to review" })
      : null;
  return (
    <span className="inline-flex gap-2 tabular-nums">
      {needsYouPhrase ? (
        <span className="text-warning-ink" title={needsYouPhrase}>
          <span aria-hidden>{needsYou}</span>
          <span className="sr-only">{needsYouPhrase}</span>
        </span>
      ) : null}
      {reviewPhrase ? (
        <span title={reviewPhrase}>
          <span aria-hidden>{toReview}</span>
          <span className="sr-only">{reviewPhrase}</span>
        </span>
      ) : null}
    </span>
  );
}

function countNeedsYou(threads: readonly ThreadListItem[] | null) {
  const counts = new Map<string, number>();
  for (const thread of threads ?? []) {
    if (thread.chatState.state !== "needs_you" || thread.workId === null) continue;
    counts.set(thread.workId, (counts.get(thread.workId) ?? 0) + 1);
  }
  return counts;
}
