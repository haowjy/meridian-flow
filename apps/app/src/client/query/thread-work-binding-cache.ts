import type { ThreadSnapshotResponse } from "@meridian/contracts/protocol";
import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { patchChatRow } from "./chat-projections";
import { threadQueryKeys } from "./thread-query-keys";

type ThreadWorkBinding = {
  projectId: string;
  threadId: string;
  workId: string | null;
  title?: string;
};

export function patchThreadWorkBinding(
  client: QueryClient,
  { projectId, threadId, workId, title }: ThreadWorkBinding,
  accountSignal: AbortSignal | null,
): void {
  if (accountSignal?.aborted) return;
  notifyManager.batch(() => {
    patchChatRow(client, projectId, threadId, {
      workId,
      threadListItem: (row) => ({
        ...row,
        workId,
        work:
          workId && title !== undefined
            ? { id: workId, title }
            : row.work?.id === workId
              ? row.work
              : null,
      }),
      projectChatItem: (row) => ({
        ...row,
        work:
          workId && title !== undefined
            ? { id: workId, title }
            : row.work?.id === workId
              ? row.work
              : null,
      }),
    });
    client.setQueryData<ThreadSnapshotResponse>(threadQueryKeys.snapshot(threadId), (current) =>
      current ? { ...current, thread: { ...current.thread, workId } } : current,
    );
  });
}
