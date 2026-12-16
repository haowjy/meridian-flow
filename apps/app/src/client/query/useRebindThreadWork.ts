import type { Work } from "@meridian/contracts/works";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useAccountEpochSignal } from "@/client/account/account-context";
import { rebindThreadWork } from "@/client/api/threads-api";
import { useCommandDriver } from "@/client/commands/driver-context";
import { invalidateThreadProjectionDependencies } from "./thread-invalidation";
import { patchThreadWorkBinding } from "./thread-work-binding-cache";
import { workCommandOf } from "./work-commands";

export function useRebindThreadWork(projectId: string, threadId: string) {
  const client = useQueryClient();
  const driver = useCommandDriver();
  const accountSignal = useAccountEpochSignal();
  return useMutation({
    onMutate: (work: Pick<Work, "id" | "name">) => {
      accountSignal.throwIfAborted();
      patchThreadWorkBinding(
        client,
        { projectId, threadId, workId: work.id, title: work.name },
        accountSignal,
      );
    },
    mutationFn: async (work: Pick<Work, "id" | "name">) => {
      accountSignal.throwIfAborted();
      const pendingCreate = driver?.getSnapshot().records.find((record) => {
        if (record.state === "done" || record.state === "never") return false;
        const command = workCommandOf(record);
        return command?.operation === "create" && command.workId === work.id;
      });
      if (pendingCreate && driver) {
        const settled = await driver.whenSettled(pendingCreate.id);
        accountSignal.throwIfAborted();
        if (settled?.state !== "done") throw new Error("Work creation did not settle");
      }
      return rebindThreadWork(threadId, { workId: work.id });
    },
    onSuccess: ({ after, draftId }) => {
      patchThreadWorkBinding(
        client,
        { projectId, threadId, workId: after.workId, title: after.name, draftId },
        accountSignal,
      );
    },
    onError: () => {
      if (accountSignal.aborted) return;
      invalidateThreadProjectionDependencies(client, { projectId, threadId });
    },
  });
}
