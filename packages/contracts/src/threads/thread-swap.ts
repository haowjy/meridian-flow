import { z } from "zod";
import { reasoningLevelSchema } from "../agents/execution-knobs.js";
import { agentSelectionSchema } from "../agents/index.js";

export const threadSwapPreviewRequestSchema = z.strictObject({
  agent: agentSelectionSchema.nullish(),
  modelId: z.string().min(1).nullish(),
  effort: reasoningLevelSchema.nullish(),
  runnerKind: z.string().min(1).optional(),
});
export type ThreadSwapPreviewRequest = z.infer<typeof threadSwapPreviewRequestSchema>;

export const threadSwapPreviewSchema = z.object({
  cacheState: z.enum(["warm", "cold"]),
  estimatedExtraInputCredits: z.number().int().positive().nullable(),
  previousWarmSetup: z
    .object({
      agentSlug: z.string(),
      agentName: z.string(),
      definitionRevisionId: z.uuid(),
      modelId: z.string(),
      modelName: z.string(),
      effort: reasoningLevelSchema.nullable(),
      runnerKind: z.string(),
    })
    .nullable(),
  contextDegradation: z.enum(["none", "reasoning_dropped", "history_converted"]),
});
export type ThreadSwapPreview = z.infer<typeof threadSwapPreviewSchema>;
