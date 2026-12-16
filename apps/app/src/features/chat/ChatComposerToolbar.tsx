import type { AiWriteMode, Work } from "@meridian/contracts/works";
import { useSetChatDraft, useWorkDrafts } from "@/client/query/draft-commands";
import { useDisplayedThread } from "@/client/query/useDisplayedThread";
import {
  type ComposerAgentControlProps,
  useComposerAgentToolbarControl,
} from "@/features/agents/ComposerAgentControl";
import { ComposerToolbar, createComposerToolbarModel } from "@/features/chat/composer/toolbar";
import {
  useWriteModeToolbarControl,
  type WriteModeDrafts,
} from "@/features/chat/composer/work-controls";
import { nextDraftName } from "@/features/draft-review/draft-names";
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
  const writeModeControl = useWriteModeToolbarControl({
    value: writeMode,
    onChoose: onWriteModeChange,
    drafts: useChatDrafts(projectId, threadId, work),
  });
  const workControl = useComposerWorkToolbarControl({ projectId, threadId, work });
  const model = createComposerToolbarModel(
    [agent, work.isNoWork ? null : writeModeControl, workControl].filter(
      (control) => control !== null,
    ),
  );
  return <ComposerToolbar ariaLabel="Composer controls" model={model} />;
}

function useChatDrafts(projectId: string, threadId: string, work: Work): WriteModeDrafts | null {
  const thread = useDisplayedThread(projectId, threadId);
  const workDrafts = useWorkDrafts(projectId, work.isNoWork ? null : work.id);
  const setChatDraft = useSetChatDraft(projectId, work.id);
  const list = workDrafts.drafts;
  if (!thread || !list) return null;
  return {
    list,
    currentId: thread.draftId,
    onPick: (draftId) => setChatDraft(thread, draftId),
    onNew: () => {
      const id = workDrafts.create(nextDraftName(list));
      if (id) setChatDraft(thread, id);
    },
  };
}
