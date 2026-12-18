import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { DraftId } from "@meridian/contracts";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import type { Work } from "@meridian/contracts/works";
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
import {
  useComposerDrafts,
  useWriteTargetToolbarControl,
} from "@/features/chat/composer/work-controls";
import { useWorkToolbarPanel, type WorkChoice } from "@/features/project/work/WorkMenuPanel";

export function NewThreadComposerToolbar({
  projectId,
  work,
  selectedWorkId,
  agent: selectedAgent,
  overrides,
  rememberedOverrides,
  draftId,
  onAgentChange,
  onWorkChange,
  onDraftChange,
}: {
  projectId: string;
  work: Work | null;
  selectedWorkId: string | null;
  agent: CreationAgent | null;
  overrides: ThreadOverrides;
  rememberedOverrides?: (slug: string) => ThreadOverrides;
  draftId: DraftId | null;
  onAgentChange(choice: AgentChoice): void;
  onWorkChange(work: WorkChoice): void;
  onDraftChange(draftId: DraftId | null): void;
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
  const drafts = useComposerDrafts({
    projectId,
    work,
    currentId: draftId,
    onPick: onDraftChange,
  });
  const mode = useWriteTargetToolbarControl({
    draftId,
    onChoose: onDraftChange,
    drafts,
  });
  return (
    <ComposerToolbar
      ariaLabel={t`Composer controls`}
      model={createComposerToolbarModel(
        [agent, workControl, work && !work.isNoWork ? mode : null].filter(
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
  const unavailableLabel =
    selectedWorkId && !work?.isNoWork ? t`Unavailable Work` : t`Not in a Work`;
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
