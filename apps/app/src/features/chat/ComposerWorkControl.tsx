import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Work } from "@meridian/contracts/works";
import { useAccountEpochSignal } from "@/client/account/account-context";
import { announce } from "@/client/announcements";
import { useSetChatWork } from "@/client/query/draft-commands";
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
  const { works, noWork, nameOf } = useWorks(projectId);
  const setChatWork = useSetChatWork(projectId, threadId);
  const accountSignal = useAccountEpochSignal();
  const name = nameOf(work);
  const previousWorkId = work.isNoWork ? null : work.id;
  const panel = useWorkToolbarPanel({
    projectId,
    ariaLabel: t`Change work for this chat`,
    currentWorkId: work.id,
    onChoose: (target) => {
      if (target.id === work.id) return;
      void setChatWork(target, {
        onSuccess: ({ workId }) => {
          if (workId === previousWorkId || accountSignal.aborted) return;
          const after =
            workId === null
              ? noWork
              : (works?.find((candidate) => candidate.id === workId) ?? target);
          if (!after) return;
          announce(t`This chat now uses ${nameOf(after)}.`);
        },
        onError: (error) => {
          if (accountSignal.aborted) return;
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
