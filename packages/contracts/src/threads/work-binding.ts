import { z } from "zod";
import { aiWriteModeSchema } from "../works/ai-write-mode.js";

const base = {
  workId: z.string().min(1),
  workspaceFingerprint: z.string().min(1).optional(),
};

export const threadWorkBindingSchema = z.union([
  z.object({ ...base, draftId: z.null(), aiWriteMode: z.literal("direct") }),
  z.object({ ...base, draftId: z.string().min(1), aiWriteMode: aiWriteModeSchema }),
]);

export type ThreadWorkBinding = z.infer<typeof threadWorkBindingSchema>;
