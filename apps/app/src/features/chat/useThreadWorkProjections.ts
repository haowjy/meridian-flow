import { EventType } from "@meridian/contracts/protocol";
import { parseWorkReceipt } from "@meridian/contracts/works";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useOptionalAccountEpochSignal } from "@/client/account/account-context";
import { useThreadTransport } from "@/client/providers/TransportProvider";
import { invalidateThreadProjectionDependencies } from "@/client/query/thread-invalidation";
import { convergeWorkProjection } from "@/client/query/work-projection-cache";
import { repairWorksSnapshot } from "@/client/query/works-projection-acquisition";
import { useIsThreadPendingCreation } from "@/client/stores";

function decodeWorkReceipt(event: { type: string; metadata?: unknown }) {
  if (event.type !== EventType.TOOL_CALL_RESULT) return null;
  const metadata = event.metadata;
  if (!metadata || typeof metadata !== "object") return null;
  return parseWorkReceipt((metadata as Record<string, unknown>).workReceipt);
}

export function useThreadWorkProjections({
  threadId,
  projectId,
}: {
  threadId: string;
  projectId: string | null;
  active?: boolean;
}) {
  const transport = useThreadTransport();
  const isPendingCreation = useIsThreadPendingCreation(threadId);
  const client = useQueryClient();
  const accountSignal = useOptionalAccountEpochSignal();
  useEffect(() => {
    if (isPendingCreation) return;
    const refreshOnGap = () => {
      if (!projectId || accountSignal?.aborted) return;
      invalidateThreadProjectionDependencies(client, { threadId, projectId, skipSnapshot: true });
      void repairWorksSnapshot(client, projectId);
    };
    return transport.subscribe(threadId, {
      onGap: refreshOnGap,
      onEvent: ({ event }) => {
        if (accountSignal?.aborted) return;
        const receipt = decodeWorkReceipt(event);
        if (projectId && receipt?.changed) {
          convergeWorkProjection(client, { projectId, operation: receipt.operation });
          void repairWorksSnapshot(client, projectId);
        }
      },
    });
  }, [accountSignal, projectId, client, threadId, transport, isPendingCreation]);
}
