import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { isWorkArchived, type Work } from "@meridian/contracts/works";
import type { RefObject } from "react";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { WorkName } from "@/components/app/WorkName";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { Picker, PickerResults, PickerSearch, PickerSection } from "@/components/ui/picker";

export type WorkCatalogView =
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; works: Work[]; noWork: Work; refreshing: boolean };
export function deriveWorkPickerViewModel(catalog: WorkCatalogView, query: string) {
  const needle = query.trim().toLocaleLowerCase();
  const works =
    catalog.status === "ready"
      ? catalog.works.filter(
          (work) =>
            !isWorkArchived(work) &&
            `${work.name} ${work.handle ?? ""} ${work.goal ?? ""}`
              .toLocaleLowerCase()
              .includes(needle),
        )
      : [];
  return { ...catalog, query, works };
}

export function WorkPickerPanel({
  purposeLabel = t`Change work for this chat`,
  view,
  currentWorkId,
  onQueryChange,
  onChoose,
  searchRef,
  focusRefs,
}: {
  purposeLabel?: string;
  view: ReturnType<typeof deriveWorkPickerViewModel>;
  currentWorkId: string | null;
  onQueryChange: (query: string) => void;
  onChoose: (work: Work) => void;
  searchRef?: RefObject<HTMLInputElement | null>;
  focusRefs?: {
    selected: RefObject<HTMLButtonElement | null>;
    first: RefObject<HTMLButtonElement | null>;
    retry: RefObject<HTMLButtonElement | null>;
  };
}) {
  const noneCurrent = view.status === "ready" && currentWorkId === view.noWork.id;
  const query = view.query.trim();
  return (
    <Picker label={purposeLabel} busy={view.status === "ready" && view.refreshing}>
      <PickerSearch
        ref={searchRef}
        value={view.query}
        disabled={view.status !== "ready"}
        onChange={onQueryChange}
        label={t`Search Work`}
      />
      <PickerResults>
        {view.status === "ready" ? (
          <PickerSection>
            <li>
              <ListRow
                density="menu"
                ref={noneCurrent ? focusRefs?.selected : undefined}
                current={noneCurrent}
                onOpen={() => onChoose(view.noWork)}
                title={<Trans>None</Trans>}
              />
            </li>
          </PickerSection>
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
        {view.works.length ? (
          <PickerSection label={t`Active Work`}>
            {view.works.map((work) => {
              const current = work.id === currentWorkId;
              const helpId = `${work.id}-work-help`;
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
                    describedBy={current ? helpId : undefined}
                    onOpen={() => onChoose(work)}
                    title={<WorkName work={work} />}
                    detail={work.goal}
                    trailing={
                      current ? (
                        <span id={helpId} className="sr-only">
                          <Trans>Current Work for this chat.</Trans>
                        </span>
                      ) : null
                    }
                  />
                </li>
              );
            })}
          </PickerSection>
        ) : null}
        {view.status === "ready" && query !== "" && !view.works.length ? (
          <ListLine density="menu">
            <Trans>No Works match “{query}”.</Trans>
          </ListLine>
        ) : null}
      </PickerResults>
    </Picker>
  );
}
