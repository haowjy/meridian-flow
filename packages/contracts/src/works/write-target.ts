import { z } from "zod";
import { type DraftId, isDraftId, type WorkId } from "../ids.js";

export type WriteTarget = DraftId | null;

export const writeTargetSchema = z
  .string()
  .refine(isDraftId, { message: "Invalid draft id" })
  .transform((value) => value as DraftId)
  .nullable();

/** Single rule for a new chat's starting target (Auto-apply for now; pending Jimmy's final call). */
export function initialWriteTargetForWork(_work: { isNoWork: boolean } | null): WriteTarget {
  return null;
}

export function writeTargetAfterWorkMove(input: {
  fromWorkId: WorkId | null;
  toWorkId: WorkId | null;
  currentTarget: WriteTarget;
}): WriteTarget {
  return input.fromWorkId === input.toWorkId ? input.currentTarget : null;
}
