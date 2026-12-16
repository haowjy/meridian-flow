import type { Thread } from "@meridian/contracts/threads";
import {
  type ChatWrite,
  settledWriteMode,
  type ThreadExecutionContext,
  type Work,
} from "@meridian/contracts/works";

export function chatWrite(source: Pick<Thread, "draftId" | "aiWriteMode">): ChatWrite {
  return source.draftId
    ? { aiWriteMode: settledWriteMode(source.aiWriteMode, source.draftId), draftId: source.draftId }
    : { aiWriteMode: "direct", draftId: null };
}

export function threadExecutionContext(
  work: Pick<Work, "id" | "handle">,
  source: Pick<Thread, "draftId" | "aiWriteMode">,
): ThreadExecutionContext {
  return {
    scope: { workId: work.id, workHandle: work.handle },
    ...chatWrite(source),
  };
}
