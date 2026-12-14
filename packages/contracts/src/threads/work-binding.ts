import { z } from "zod";
import { aiWriteModeSchema } from "../works/ai-write-mode.js";

export const threadWorkBindingSchema = z.object({
  workId: z.string().min(1),
  draftId: z.string().min(1),
  workspaceFingerprint: z.string().min(1).optional(),
});

export type ThreadWorkBinding = z.infer<typeof threadWorkBindingSchema>;

export const promptBakeWorkBindingSchema = threadWorkBindingSchema.extend({
  aiWriteMode: aiWriteModeSchema.optional(),
  workContextHash: z.string().min(1).optional(),
});

export type PromptBakeWorkBinding = z.infer<typeof promptBakeWorkBindingSchema>;
