import type { AgentSelection, ReasoningLevel } from "@meridian/contracts/agents";
import type { ThreadSwapPreview } from "@meridian/contracts/threads";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import { previewThreadSwap } from "@/client/api/threads-api";
import { threadQueryKeys } from "./thread-query-keys";

const MAX_TIMER_MS = 2_147_483_000;
const CLOCK_BUFFER_MS = 250;

function isColdNow(coldAt: string | null): boolean {
  if (!coldAt) return false;
  const ms = Date.parse(coldAt);
  return Number.isFinite(ms) && ms <= Date.now();
}

export function useThreadSwapPreview({
  threadId,
  enabled,
  coldAt,
  candidate,
  turnKey,
}: {
  threadId: string;
  enabled: boolean;
  coldAt: string | null;
  candidate: {
    agent: AgentSelection | null;
    modelId: string | null;
    effort: ReasoningLevel | null;
  };
  turnKey: string | null;
}): ThreadSwapPreview | null {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  const [coldTick, setColdTick] = useState(0);

  useEffect(() => {
    if (!enabled || !coldAt) return;
    const targetMs = Date.parse(coldAt);
    if (!Number.isFinite(targetMs)) return;
    const delay = targetMs - Date.now() + CLOCK_BUFFER_MS;
    if (delay <= 0) return;
    const timer = window.setTimeout(() => setColdTick((n) => n + 1), Math.min(delay, MAX_TIMER_MS));
    return () => window.clearTimeout(timer);
  }, [enabled, coldAt, coldTick]);

  const coldByClock = isColdNow(coldAt);
  const query = useQuery({
    queryKey: [
      ...threadQueryKeys.swapPreview(threadId),
      accountId,
      candidate.agent?.slug ?? null,
      candidate.agent?.definitionRevisionId ?? null,
      candidate.modelId,
      candidate.effort,
      turnKey,
      coldByClock,
      coldTick,
    ],
    queryFn: ({ signal }) =>
      previewThreadSwap(
        threadId,
        {
          ...(candidate.agent ? { agent: candidate.agent } : {}),
          modelId: candidate.modelId,
          effort: candidate.effort,
        },
        AbortSignal.any([accountSignal, signal]),
      ),
    enabled,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    retry: false,
  });

  if (!enabled) return null;
  return query.data ?? null;
}
