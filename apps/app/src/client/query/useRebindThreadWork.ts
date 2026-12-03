import type { Work } from "@meridian/contracts/works";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAccountEpochSignal } from "@/client/account/account-context";
import { rebindThreadWork } from "@/client/api/threads-api";
import { invalidateThreadProjectionDependencies } from "./thread-invalidation";
import { patchThreadWorkBinding } from "./thread-work-binding-cache";

export function useRebindThreadWork(projectId: string, threadId: string) {
  const client = useQueryClient();
  const accountSignal = useAccountEpochSignal();
  return useMutation({
    onMutate: (work: Work) => {
      accountSignal.throwIfAborted();
      patchThreadWorkBinding(
        client,
        { projectId, threadId, workId: work.id, title: work.name },
        accountSignal,
      );
    },
    mutationFn: (work: Work) => {
      accountSignal.throwIfAborted();
      return rebindThreadWork(threadId, { workId: work.id });
    },
    onSettled: () => {
      if (accountSignal.aborted) return;
      invalidateThreadProjectionDependencies(client, { projectId, threadId });
    },
  });
}
