import { z } from "zod";

export const aiWriteModeSchema = z.enum(["direct", "draft"]);

export type AiWriteMode = z.infer<typeof aiWriteModeSchema>;

export function settledWriteMode(mode: AiWriteMode, draftId: string | null): AiWriteMode {
  return draftId ? mode : "direct";
}

export function effectiveAiWriteMode(
  applied: AiWriteMode,
  queued: AiWriteMode | null,
  draftId: string | null,
): AiWriteMode {
  return settledWriteMode(queued ?? applied, draftId);
}
