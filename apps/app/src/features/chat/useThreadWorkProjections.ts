import { EventType } from "@meridian/contracts/protocol";
import { parseWorkReceipt, WORK_CONTEXT_PROJECTION_EVENT } from "@meridian/contracts/works";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { useOptionalAccountEpochSignal } from "@/client/account/account-context";
import { useThreadTransport } from "@/client/providers/TransportProvider";
import { invalidateThreadProjectionDependencies } from "@/client/query/thread-invalidation";
import { patchThreadWorkBinding } from "@/client/query/thread-work-binding-cache";
import { convergeWorkProjection } from "@/client/query/work-projection-cache";
import { repairWorksSnapshot } from "@/client/query/works-projection-acquisition";
import { useIsThreadPendingCreation } from "@/client/stores";

function decodeWorkProjection(
  threadId: string,
  event: { type: string; name?: string; value?: unknown },
) {
  if (event.type !== EventType.CUSTOM || event.name !== WORK_CONTEXT_PROJECTION_EVENT) return null;
  const value = event.value;
  if (!value || typeof value !== "object") return null;
  const { threadId: eventThreadId, projectId, scope } = value as Record<string, unknown>;
  if (
    eventThreadId !== threadId ||
    typeof projectId !== "string" ||
    !scope ||
    typeof scope !== "object"
  ) {
    return null;
  }
  const { workId } = scope as Record<string, unknown>;
  return typeof workId === "string" ? { threadId, projectId, workId } : null;
}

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
}) {
  const transport = useThreadTransport();
  const isPendingCreation = useIsThreadPendingCreation(threadId);
  const client = useQueryClient();
  const accountSignal = useOptionalAccountEpochSignal();
  useEffect(() => {
    if (isPendingCreation) return;
    const refresh = () => {
      if (!projectId || accountSignal?.aborted) return;
      invalidateThreadProjectionDependencies(client, { threadId, projectId });
      void repairWorksSnapshot(client, projectId);
    };
    return transport.subscribe(threadId, {
      onLiveState: refresh,
      onGap: refresh,
      onEvent: ({ event }) => {
        if (accountSignal?.aborted) return;
        const receipt = decodeWorkReceipt(event);
        if (projectId && receipt?.changed) {
          convergeWorkProjection(client, { projectId, operation: receipt.operation });
          void repairWorksSnapshot(client, projectId);
        }
        const binding = decodeWorkProjection(threadId, event);
        if (!binding) return;
        patchThreadWorkBinding(client, binding, accountSignal);
        invalidateThreadProjectionDependencies(client, binding);
      },
    });
  }, [accountSignal, projectId, client, threadId, transport, isPendingCreation]);
}
