import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Work } from "@meridian/contracts/works";
import { useRef, useState } from "react";
import { useAccountEpochSignal } from "@/client/account/account-context";
import { announce } from "@/client/announcements";
import { isMeridianApiError } from "@/client/api/http-client";
import { useRebindThreadWork } from "@/client/query/useRebindThreadWork";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { useWorks } from "@/client/query/useWorks";
import { notifyFailure } from "@/components/app/failure-toast";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import {
  ComposerCurrentValueTrigger,
  type ComposerToolbarControl,
} from "@/features/chat/composer/toolbar";
import { useManageWorks } from "@/features/project/work/ManageWorksDialog";
import {
  deriveWorkPickerViewModel,
  type WorkCatalogView,
  WorkMenuPanel,
} from "@/features/project/work/WorkMenuPanel";

export function useComposerWorkToolbarControl({
  projectId,
  threadId,
  work,
}: {
  projectId: string;
  threadId: string;
  work: Work;
}): ComposerToolbarControl {
  const [query, setQuery] = useState("");
  const { works, noWork, nameOf, status, isFetching, refetch } = useWorks(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const manageWorks = useManageWorks();
  const mutation = useRebindThreadWork(projectId, threadId);
  const accountSignal = useAccountEpochSignal();
  const searchRef = useRef<HTMLInputElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  const catalog: WorkCatalogView =
    status === "error"
      ? { status: "error", retry: refetch }
      : noWork
        ? { status: "ready", works: works ?? [], noWork, refreshing: isFetching }
        : { status: "loading" };
  const view = deriveWorkPickerViewModel(catalog, query);
  const pageId = view.status;
  const noneSelected = work.isNoWork;
  const name = nameOf(work);
  return {
    id: "work",
    priority: 100,
    item: {
      ariaLabel: t`Change work for this chat, currently ${name}`,
      label: <Trans>Work</Trans>,
      value: name,
    },
    inline: ({ trigger }) => (
      <ComposerCurrentValueTrigger
        binding={trigger}
        ariaLabel={t`Change work for this chat, currently ${name}`}
      >
        <WorkIdentity work={work} unavailableLabel={t`Unavailable`} />
      </ComposerCurrentValueTrigger>
    ),
    panel: {
      ariaLabel: t`Change work for this chat`,
      size: "catalog",
      focus: {
        pageId,
        repairRevision: [query, ...view.works.map(({ id }) => id)].join("\0"),
        candidates:
          pageId === "ready"
            ? [
                { key: "search", ref: searchRef },
                { key: `selected:${noneSelected ? "none" : work.id}`, ref: selectedRef },
                { key: `first:${view.works[0]?.id ?? "none"}`, ref: firstRef },
              ]
            : pageId === "error"
              ? [{ key: "retry", ref: retryRef }]
              : [],
        fallback: "content",
      },
      render: ({ terminalClose }) => (
        <WorkMenuPanel
          projectId={projectId}
          purposeLabel={t`Change work for this chat`}
          view={view}
          currentWorkId={work.id}
          onQueryChange={setQuery}
          onNewWork={
            canEditSpace && manageWorks
              ? () => {
                  terminalClose();
                  setQuery("");
                  manageWorks.openCreate();
                }
              : undefined
          }
          onChoose={(target) => {
            terminalClose();
            setQuery("");
            if (target.id === work.id) return;
            mutation.mutate(target, {
              onSuccess: () => {
                if (!accountSignal.aborted) announce(t`This chat now uses ${nameOf(target)}.`);
              },
              onError: (error) => {
                if (
                  accountSignal.aborted ||
                  !isMeridianApiError(error) ||
                  (error.status ?? 500) >= 500
                )
                  return;
                notifyFailure({
                  key: `thread-work:${threadId}`,
                  title: t`Couldn't change Work`,
                  detail: error,
                });
              },
            });
          }}
          searchRef={searchRef}
          focusRefs={{ selected: selectedRef, first: firstRef, retry: retryRef }}
        />
      ),
    },
  };
}
