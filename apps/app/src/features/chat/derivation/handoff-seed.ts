import type { Turn } from "@meridian/contracts/protocol";

const OPTIMISTIC_SEED_PREFIX = "optimistic-seed:";

type SeedSource = {
  sourceThreadId: string;
  sourceRef?: string | null;
  sourceTitle: string | null;
  cutoffTurnId: string;
};

export function optimisticHandoffSeed(
  input: SeedSource & {
    threadId: string;
    createdAt: string;
    id?: string;
    position?: number;
    prevTurnId?: string | null;
  },
): Turn {
  return {
    id: input.id ?? `${OPTIMISTIC_SEED_PREFIX}${input.threadId}`,
    threadId: input.threadId,
    position: input.position ?? 1,
    prevTurnId: input.prevTurnId ?? null,
    role: "system",
    origin: "system",
    writeMode: null,
    status: "complete",
    promptBakeId: null,
    finishReason: null,
    inputTokens: 0,
    outputTokens: 0,
    totalCostUsd: "0",
    responseCount: 0,
    usage: null,
    error: null,
    metadata: {
      kind: "derivation_seed",
      derivation: "handoff",
      sourceThreadId: input.sourceThreadId,
      ...(input.sourceRef ? { sourceRef: input.sourceRef } : {}),
      sourceTitle: input.sourceTitle,
      cutoffTurnId: input.cutoffTurnId,
    },
    createdAt: input.createdAt,
    completedAt: input.createdAt,
    blocks: [],
    executionId: null,
    reservedForUserTurnIds: [],
    delivery: null,
    forgottenBy: null,
    siblingIds: [],
    responses: [],
  };
}
