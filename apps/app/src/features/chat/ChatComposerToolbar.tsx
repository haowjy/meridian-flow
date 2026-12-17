import type { DraftId } from "@meridian/contracts";
import type { Work } from "@meridian/contracts/works";
import { useSetChatWriteTarget } from "@/client/query/draft-commands";
import { useDisplayedThread } from "@/client/query/useDisplayedThread";
import {
  type ComposerAgentControlProps,
  useComposerAgentToolbarControl,
} from "@/features/agents/ComposerAgentControl";
import { ComposerToolbar, createComposerToolbarModel } from "@/features/chat/composer/toolbar";
import {
  useComposerDrafts,
  useWriteTargetToolbarControl,
} from "@/features/chat/composer/work-controls";
import { useComposerWorkToolbarControl } from "./ComposerWorkControl";
import { useChatWriteTarget } from "./useChatWriteTarget";

export function ChatComposerToolbar({
  projectId,
  threadId,
  work,
  agent: agentProps,
  runningTurn,
}: {
  projectId: string;
  threadId: string;
  work: Work;
  agent: ComposerAgentControlProps | null;
  runningTurn?: { draftId?: DraftId | null } | null;
}) {
  const agent = useComposerAgentToolbarControl(agentProps);
  const thread = useDisplayedThread(projectId, threadId);
  const namedWorkId = work.isNoWork ? null : work.id;
  const setWriteTarget = useSetChatWriteTarget(projectId, namedWorkId);
  const writeTarget = useChatWriteTarget(thread, null, runningTurn);
  const drafts = useComposerDrafts({
    projectId,
    work: thread ? work : null,
    currentId: writeTarget.draftId,
    onPick: (draftId) => {
      if (thread) setWriteTarget(thread, { draftId });
    },
    onNew: (list) => {
      if (thread) setWriteTarget(thread, { create: true, drafts: list });
    },
  });
  const writeTargetControl = useWriteTargetToolbarControl({
    draftId: writeTarget.draftId,
    onChoose: (draftId) => {
      if (thread) setWriteTarget(thread, { draftId });
    },
    drafts,
    takesEffectNextReply: writeTarget.takesEffectNextReply,
    runningTurnDraftId: writeTarget.runningTurnDraftId,
  });
  const workControl = useComposerWorkToolbarControl({
    projectId,
    threadId,
    work,
    currentDraftId: writeTarget.draftId,
  });
  const model = createComposerToolbarModel(
    [agent, workControl, work.isNoWork ? null : writeTargetControl].filter(
      (control) => control !== null,
    ),
  );
  return <ComposerToolbar ariaLabel="Composer controls" model={model} />;
}
