import type { ChatState, Thread, ThreadListItem } from "@meridian/contracts/threads";

export interface ThreadListProjectionInput {
  thread: Thread;
  workTitle: string | null;
  chatState: ChatState;
}

export function toThreadListItem(input: ThreadListProjectionInput): ThreadListItem {
  return {
    ...input.thread,
    work:
      input.thread.workId && input.workTitle
        ? { id: input.thread.workId, title: input.workTitle }
        : null,
    chatState: input.chatState,
  };
}
