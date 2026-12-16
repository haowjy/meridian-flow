import type { AiWriteMode, Work } from "@meridian/contracts/works";
import { useHasPendingChatDraftPick, useSetChatDraft } from "@/client/query/draft-commands";
import { useDisplayedThread } from "@/client/query/useDisplayedThread";
import {
  type ComposerAgentControlProps,
  useComposerAgentToolbarControl,
} from "@/features/agents/ComposerAgentControl";
import { ComposerToolbar, createComposerToolbarModel } from "@/features/chat/composer/toolbar";
import {
  useComposerDrafts,
  useWriteModeToolbarControl,
} from "@/features/chat/composer/work-controls";
import { useComposerWorkToolbarControl } from "./ComposerWorkControl";

export function ChatComposerToolbar({
  projectId,
  threadId,
  work,
  agent: agentProps,
  writeMode,
  onWriteModeChange,
}: {
  projectId: string;
  threadId: string;
  work: Work;
  agent: ComposerAgentControlProps | null;
  writeMode: AiWriteMode;
  onWriteModeChange(mode: AiWriteMode): void;
}) {
  const agent = useComposerAgentToolbarControl(agentProps);
  const thread = useDisplayedThread(projectId, threadId);
  const setChatDraft = useSetChatDraft(projectId, work.id);
  const hasPendingDraftPick = useHasPendingChatDraftPick(threadId);
  const drafts = useComposerDrafts({
    projectId,
    work: thread ? work : null,
    currentId: thread?.draftId ?? null,
    onPick: (draftId) => {
      if (thread) setChatDraft(thread, draftId);
    },
  });
  const writeModeControl = useWriteModeToolbarControl({
    value: hasPendingDraftPick ? "draft" : writeMode,
    onChoose: onWriteModeChange,
    drafts,
  });
  const workControl = useComposerWorkToolbarControl({ projectId, threadId, work });
  const model = createComposerToolbarModel(
    [agent, work.isNoWork ? null : writeModeControl, workControl].filter(
      (control) => control !== null,
    ),
  );
  return <ComposerToolbar ariaLabel="Composer controls" model={model} />;
}
