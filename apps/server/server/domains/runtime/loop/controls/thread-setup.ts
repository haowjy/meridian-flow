import { reasoningLevelSchema } from "@meridian/contracts/agents";
import type { Turn } from "@meridian/contracts/threads";
import { effortLevels } from "@meridian-flow/mars-schema";
import { type ModelInfo, resolveReasoning } from "@meridian-flow/runtime/gateway";
import { z } from "zod";
import { PromptEpochMetadataCodec } from "../../../threads/index.js";

export const LOOP_RUNNER = "loop";
export const FLOW_CACHE_PARTITION = "flow";

export function byoCachePartition(credentialId: string, credentialVersion: number): string {
  return `byo:${credentialId}:v${credentialVersion}`;
}

export const sentModelSetupSchema = z.object({
  modelId: z.string(),
  mediaLinkWindowSeconds: z.number().positive().nullish(),
  wire: z.enum(["anthropic", "openai", "gemini", "openai-compatible"]).nullable(),
  effort: reasoningLevelSchema.nullable(),
  resolvedEffort: reasoningLevelSchema.nullable(),
  cachePartition: z.string().nullish(),
});

export function resolvedEffort(model: ModelInfo | undefined, effort: string | undefined) {
  if (!model) return null;
  const resolved = resolveReasoning(effort, model.reasoning, effortLevels());
  return resolved === "default" ? null : resolved.effort;
}

export function reasoningBeforeAgentSwap(turns: readonly Turn[], swapping: boolean): Set<string> {
  const boundary = swapping
    ? Number.POSITIVE_INFINITY
    : turns.reduce((latest, turn) => {
        if (turn.status !== "complete" || !turn.promptBakeId) return latest;
        const epoch = PromptEpochMetadataCodec.safeParse(turn.metadata).data;
        return epoch?.cause === "swap" ? Math.max(latest, turn.position) : latest;
      }, -1);
  return new Set(turns.filter((turn) => turn.position < boundary).map(({ id }) => id));
}
