import type { Thread } from "@meridian/contracts/threads";
import type { ChatWrite, ThreadExecutionContext, Work } from "@meridian/contracts/works";

export function chatWrite(source: Pick<Thread, "draftId">): ChatWrite {
  return { draftId: source.draftId };
}

export function threadExecutionContext(
  work: Pick<Work, "id" | "handle">,
  source: Pick<Thread, "draftId">,
): ThreadExecutionContext {
  return {
    scope: { workId: work.id, workHandle: work.handle },
    ...chatWrite(source),
  };
}
