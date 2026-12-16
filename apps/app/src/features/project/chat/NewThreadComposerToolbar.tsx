import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import type { AiWriteMode, Work } from "@meridian/contracts/works";
import { useWorkDrafts } from "@/client/query/draft-commands";
import { useWorks } from "@/client/query/useWorks";
import { WorkIdentity } from "@/components/app/WorkIdentity";
import type { AgentChoice } from "@/features/agents/AgentPicker";
import { useComposerAgentToolbarControl } from "@/features/agents/ComposerAgentControl";
import type { CreationAgent } from "@/features/agents/creation-agent";
import {
  ComposerCurrentValueTrigger,
  ComposerToolbar,
  type ComposerToolbarControl,
  createComposerToolbarModel,
} from "@/features/chat/composer/toolbar";
import { useWriteModeToolbarControl } from "@/features/chat/composer/work-controls";
import { nextDraftName } from "@/features/draft-review/draft-names";
import { useWorkToolbarPanel, type WorkChoice } from "@/features/project/work/WorkMenuPanel";

export function NewThreadComposerToolbar({
  projectId,
  work,
  selectedWorkId,
  agent: selectedAgent,
  overrides,
  rememberedOverrides,
  writeMode,
  draftId,
  onAgentChange,
  onWorkChange,
  onWriteModeChange,
  onDraftChange,
}: {
  projectId: string;
  work: Work | null;
  selectedWorkId: string | null;
  agent: CreationAgent | null;
  overrides: ThreadOverrides;
  rememberedOverrides?: (slug: string) => ThreadOverrides;
  writeMode: AiWriteMode;
  draftId: string | null;
  onAgentChange(choice: AgentChoice): void;
  onWorkChange(work: WorkChoice): void;
  onWriteModeChange(mode: AiWriteMode): void;
  onDraftChange(draftId: string): void;
}) {
  const agent = useComposerAgentToolbarControl({
    mode: "interactive",
    projectId,
    selectedAgent,
    overrides,
    rememberedOverrides,
    onChoose: onAgentChange,
  });
  const workControl = useProspectiveWorkControl({
    work,
    selectedWorkId,
    projectId,
    onWorkChange,
  });
  const workDrafts = useWorkDrafts(projectId, work && !work.isNoWork ? work.id : null);
  const list = workDrafts.drafts;
  const mode = useWriteModeToolbarControl({
    value: writeMode,
    onChoose: onWriteModeChange,
    drafts: list
      ? {
          list,
          currentId: draftId,
          onPick: onDraftChange,
          onNew: () => {
            const id = workDrafts.create(nextDraftName(list));
            if (id) onDraftChange(id);
          },
        }
      : null,
  });
  return (
    <ComposerToolbar
      ariaLabel={t`Composer controls`}
      model={createComposerToolbarModel(
        [agent, work && !work.isNoWork ? mode : null, workControl].filter(
          (control) => control !== null,
        ),
      )}
    />
  );
}

function useProspectiveWorkControl({
  work,
  selectedWorkId,
  projectId,
  onWorkChange,
}: {
  projectId: string;
  work: Work | null;
  selectedWorkId: string | null;
  onWorkChange(work: WorkChoice): void;
}): ComposerToolbarControl {
  const unavailableLabel = selectedWorkId && !work?.isNoWork ? t`Unavailable Work` : t`No Work`;
  const { nameOf } = useWorks(projectId);
  const name = work ? nameOf(work) : unavailableLabel;
  const label = t`Choose Work for new chat, currently ${name}`;
  const panel = useWorkToolbarPanel({
    projectId,
    ariaLabel: t`Choose Work for new chat`,
    currentWorkId: selectedWorkId,
    onChoose: onWorkChange,
  });
  return {
    id: "work",
    priority: 100,
    item: {
      ariaLabel: label,
      label: <Trans>Work</Trans>,
      value: name,
    },
    inline: ({ trigger }) => (
      <ComposerCurrentValueTrigger binding={trigger} ariaLabel={label}>
        <WorkIdentity work={work} unavailableLabel={unavailableLabel} />
      </ComposerCurrentValueTrigger>
    ),
    panel,
  };
}
