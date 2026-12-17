import type { DraftId } from "@meridian/contracts";
import type { WorkDraft } from "@meridian/contracts/drafts";
import { useMemo } from "react";

import { useCommands } from "@/client/commands/driver-context";
import { projectChatDraftOn } from "@/client/query/draft-commands";

export interface ChatWriteTarget {
  workId: string | null;
  draftId: DraftId | null;
  draft: WorkDraft | null;
  isDraft: boolean;
  /** `undefined` when idle; `null` when the active reply writes Auto-apply; `DraftId` when writing a draft. */
  runningTurnDraftId: DraftId | null | undefined;
  /** True when the chat's stored target differs from the currently running reply's pinned target. */
  takesEffectNextReply: boolean;
}

export function useChatWriteTarget(
  thread: { id: string; workId: string | null; draftId: DraftId | null } | null | undefined,
  workDrafts?: readonly WorkDraft[] | null,
  runningTurn?: { draftId?: DraftId | null } | null,
): ChatWriteTarget {
  const records = useCommands();
  return useMemo(() => {
    const projected = thread ? projectChatDraftOn(records, thread) : null;
    const workId = projected?.workId ?? null;
    const draftId = projected?.draftId ?? null;
    const draft = draftId ? (workDrafts?.find((entry) => entry.id === draftId) ?? null) : null;
    const runningTurnDraftId = runningTurn ? (runningTurn.draftId ?? null) : undefined;
    const takesEffectNextReply = runningTurnDraftId !== undefined && runningTurnDraftId !== draftId;
    return {
      workId,
      draftId,
      draft,
      isDraft: draftId !== null,
      runningTurnDraftId,
      takesEffectNextReply,
    };
  }, [records, thread, workDrafts, runningTurn]);
}
