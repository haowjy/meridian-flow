import { z } from "zod";
import { type DraftId, isDraftId, type WorkId } from "../ids.js";

export type WriteTarget = DraftId | null;

export const writeTargetSchema = z
  .string()
  .refine(isDraftId, { message: "Invalid draft id" })
  .transform((value) => value as DraftId)
  .nullable();

/** Single rule for a new chat's starting target: every new chat starts on Auto-apply. */
export function initialWriteTargetForWork(_work: { isNoWork: boolean } | null): WriteTarget {
  return null;
}

/**
 * Single rule for an explicit derivation (fork, handoff, or spawn):
 * keeps the source chat's draft when the source is in a named Work and the caller
 * can write it (`edit`/`owner`); otherwise starts on Auto-apply.
 * Callers still validate the draft is living in that Work at persistence time.
 */
export function inheritedWriteTarget(input: {
  sourceDraftId: WriteTarget;
  inNamedWork: boolean;
  canWriteDraft: boolean;
}): WriteTarget {
  if (!input.inNamedWork || !input.canWriteDraft) return null;
  return input.sourceDraftId;
}

export function writeTargetAfterWorkMove(input: {
  fromWorkId: WorkId | null;
  toWorkId: WorkId | null;
  currentTarget: WriteTarget;
}): WriteTarget {
  return input.fromWorkId === input.toWorkId ? input.currentTarget : null;
}
