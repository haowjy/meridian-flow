import type { DraftId } from "@meridian/contracts";
import type { ThreadSnapshotResponse } from "@meridian/contracts/protocol";
import { notifyManager, type QueryClient } from "@tanstack/react-query";
import { patchChatRow } from "./chat-projections";
import { threadQueryKeys } from "./thread-query-keys";

type ThreadWorkBinding = {
  projectId: string;
  threadId: string;
  workId: string | null;
  title?: string;
  draftId?: DraftId | null;
};

export function patchThreadWorkBinding(
  client: QueryClient,
  { projectId, threadId, workId, title, draftId }: ThreadWorkBinding,
  accountSignal: AbortSignal | null,
): void {
  if (accountSignal?.aborted) return;
  const workOf = (current: { id: string; title: string } | null | undefined) =>
    workId && title !== undefined ? { id: workId, title } : current?.id === workId ? current : null;
  notifyManager.batch(() => {
    patchChatRow(client, projectId, threadId, {
      workId,
      threadListItem: (row) => ({
        ...row,
        workId,
        work: workOf(row.work),
        ...(draftId !== undefined ? { draftId } : {}),
      }),
      projectChatItem: (row) => ({ ...row, work: workOf(row.work) }),
    });
    client.setQueryData<ThreadSnapshotResponse>(threadQueryKeys.snapshot(threadId), (current) =>
      current
        ? {
            ...current,
            thread: {
              ...current.thread,
              workId,
              ...(draftId !== undefined ? { draftId } : {}),
            },
          }
        : current,
    );
  });
}
