import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Work } from "@meridian/contracts/works";
import { useAccountEpochSignal } from "@/client/account/account-context";
import { announce } from "@/client/announcements";
import { isMeridianApiError } from "@/client/api/http-client";
import { useRebindThreadWork } from "@/client/query/useRebindThreadWork";
import { useWorks } from "@/client/query/useWorks";
import { notifyFailure } from "@/components/app/failure-toast";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import {
  ComposerCurrentValueTrigger,
  type ComposerToolbarControl,
} from "@/features/chat/composer/toolbar";
import { useWorkToolbarPanel } from "@/features/project/work/WorkMenuPanel";

export function useComposerWorkToolbarControl({
  projectId,
  threadId,
  work,
}: {
  projectId: string;
  threadId: string;
  work: Work;
}): ComposerToolbarControl {
  const { nameOf } = useWorks(projectId);
  const mutation = useRebindThreadWork(projectId, threadId);
  const accountSignal = useAccountEpochSignal();
  const name = nameOf(work);
  const panel = useWorkToolbarPanel({
    projectId,
    ariaLabel: t`Change work for this chat`,
    currentWorkId: work.id,
    onChoose: (target) => {
      if (target.id === work.id) return;
      mutation.mutate(target, {
        onSuccess: ({ after, changed }) => {
          if (changed && !accountSignal.aborted) {
            const current = nameOf({ id: after.workId, name: after.name, isNoWork: !after.handle });
            announce(t`This chat now uses ${current}.`);
          }
        },
        onError: (error) => {
          if (accountSignal.aborted || !isMeridianApiError(error) || (error.status ?? 500) >= 500)
            return;
          notifyFailure({
            key: `thread-work:${threadId}`,
            title: t`Couldn't change Work`,
            detail: error,
          });
        },
      });
    },
  });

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
    panel,
  };
}
