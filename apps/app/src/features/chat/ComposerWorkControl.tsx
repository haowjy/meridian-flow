import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { DraftId } from "@meridian/contracts";
import type { Work } from "@meridian/contracts/works";
import { useAccountEpochSignal } from "@/client/account/account-context";
import { announce } from "@/client/announcements";
import { useSetChatWork } from "@/client/query/draft-commands";
import { useWorks } from "@/client/query/useWorks";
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
  currentDraftId = null,
}: {
  projectId: string;
  threadId: string;
  work: Work;
  currentDraftId?: DraftId | null;
}): ComposerToolbarControl {
  const { works, noWork, nameOf } = useWorks(projectId);
  const setChatWork = useSetChatWork(projectId, threadId, {
    workId: work.id,
    draftId: currentDraftId,
  });
  const accountSignal = useAccountEpochSignal();
  const name = nameOf(work);
  const previousWorkId = work.isNoWork ? null : work.id;
  const panel = useWorkToolbarPanel({
    projectId,
    ariaLabel: t`Change work for this chat`,
    currentWorkId: work.id,
    onChoose: (target) => {
      if (target.id === work.id) return;
      setChatWork(target, ({ workId }) => {
        if (workId === previousWorkId || accountSignal.aborted) return;
        const after =
          workId === null
            ? noWork
            : (works?.find((candidate) => candidate.id === workId) ?? target);
        if (!after) return;
        announce(t`This chat now uses ${nameOf(after)}.`);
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
