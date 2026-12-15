import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import type { AiWriteMode, Work } from "@meridian/contracts/works";
import { useRef, useState } from "react";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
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
import { useManageWorks } from "@/features/project/work/ManageWorksDialog";
import { deriveWorkPickerViewModel, WorkMenuPanel } from "@/features/project/work/WorkMenuPanel";

export function NewThreadComposerToolbar({
  projectId,
  work,
  selectedWorkId,
  works,
  noWork,
  worksStatus,
  agent: selectedAgent,
  overrides,
  rememberedOverrides,
  writeMode,
  onAgentChange,
  onWorkChange,
  onWriteModeChange,
  onRetryWorks,
}: {
  projectId: string;
  work: Work | null;
  selectedWorkId: string | null;
  works: Work[];
  noWork: Work | null;
  worksStatus: "loading" | "error" | "ready";
  agent: CreationAgent | null;
  overrides: ThreadOverrides;
  rememberedOverrides?: (slug: string) => ThreadOverrides;
  writeMode: AiWriteMode;
  onAgentChange(choice: AgentChoice): void;
  onWorkChange(work: Work): void;
  onWriteModeChange(mode: AiWriteMode): void;
  onRetryWorks(): void;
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
    works,
    noWork,
    worksStatus,
    onWorkChange,
    onRetryWorks,
  });
  const mode = useWriteModeToolbarControl({ value: writeMode, onChoose: onWriteModeChange });
  return (
    <ComposerToolbar
      ariaLabel={t`Composer controls`}
      model={createComposerToolbarModel(
        [agent, work ? mode : null, workControl].filter((control) => control !== null),
      )}
    />
  );
}

function useProspectiveWorkControl({
  work,
  selectedWorkId,
  projectId,
  works,
  noWork,
  worksStatus,
  onWorkChange,
  onRetryWorks,
}: {
  projectId: string;
  work: Work | null;
  selectedWorkId: string | null;
  works: Work[];
  noWork: Work | null;
  worksStatus: "loading" | "error" | "ready";
  onWorkChange(work: Work): void;
  onRetryWorks(): void;
}): ComposerToolbarControl {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const selectedRef = useRef<HTMLButtonElement | null>(null);
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const retryRef = useRef<HTMLButtonElement | null>(null);
  const catalog =
    worksStatus === "error"
      ? { status: "error" as const, retry: onRetryWorks }
      : worksStatus === "loading" || !noWork
        ? { status: "loading" as const }
        : { status: "ready" as const, works, noWork, refreshing: false };
  const view = deriveWorkPickerViewModel(catalog, query);

  const unavailableLabel = selectedWorkId && !work?.isNoWork ? t`Unavailable Work` : t`No Work`;
  const { nameOf } = useWorks(projectId);
  const { canEditSpace } = useSpaceRole(projectId);
  const manageWorks = useManageWorks();
  const name = work ? nameOf(work) : unavailableLabel;
  const label = t`Choose Work for new chat, currently ${name}`;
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
    panel: {
      ariaLabel: t`Choose Work for new chat`,
      size: "catalog",
      focus: {
        pageId: view.status,
        repairRevision: [query, ...view.works.map(({ id }) => id)].join("\0"),
        candidates:
          view.status === "ready"
            ? [
                { key: "search", ref: searchRef },
                { key: `selected:${selectedWorkId}`, ref: selectedRef },
                { key: `first:${view.works[0]?.id ?? "none"}`, ref: firstRef },
              ]
            : view.status === "error"
              ? [{ key: "retry", ref: retryRef }]
              : [],
        fallback: "content",
      },
      render: ({ terminalClose }) => (
        <WorkMenuPanel
          projectId={projectId}
          purposeLabel={t`Choose Work for new chat`}
          view={view}
          currentWorkId={selectedWorkId}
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
          onChoose={(next) => {
            setQuery("");
            onWorkChange(next);
            terminalClose();
          }}
          searchRef={searchRef}
          focusRefs={{ selected: selectedRef, first: firstRef, retry: retryRef }}
        />
      ),
    },
  };
}
