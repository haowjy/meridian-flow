import { z } from "zod";
import { type DraftId, isDraftId, type WorkId } from "../ids.js";

export type WriteTarget = DraftId | null;

export const writeTargetSchema = z
  .string()
  .refine(isDraftId, { message: "Invalid draft id" })
  .transform((value) => value as DraftId)
  .nullable();

/** Single rule for a new chat's starting target: every new chat starts on Auto-apply. */
export function initialWriteTargetForWork(): WriteTarget {
  return null;
}

export type DerivationKind = "handoff" | "fork" | "spawn";

/**
 * How a new or derived chat gets its write target inside a named Work.
 * A No Work chat always resolves to `null`.
 * - `DraftId`: use it if it is a living draft of the named Work; otherwise settle to `null`.
 * - `null`: Auto-apply (no draft).
 * - `{ kind: "fresh" }`: mint a new draft in the named Work (e.g. `spawn({ draft: "new" })`).
 */
export type ChatDraftIntent = WriteTarget | { kind: "fresh" };

export type InheritedPlacement = {
  workId: WorkId | null;
  draftId: ChatDraftIntent;
};

/**
 * Single rule for every derived chat's inherited placement (handoff, fork, spawn):
 * - Keeps the source chat's Work (`source.workId`).
 * - In No Work (`!source.inNamedWork`), target is always Auto-apply (`null`).
 * - For `spawn`, an explicit resolved `explicitDraft` overrides the source target
 *   (`null` = Auto-apply, `DraftId` = matched draft, `{ kind: "fresh" }` = new draft).
 * - For a collaborator `fork` (`!actor.isOwner`), keeps the source's draft only when
 *   `actor.canWriteDraft` (`edit`/`owner` role); otherwise Auto-apply (`null`).
 * - Otherwise keeps `source.draftId` (validated as living in that Work at persistence time).
 */
export function inheritedPlacement(input: {
  source: { workId: WorkId | null; draftId: WriteTarget; inNamedWork: boolean };
  actor: { isOwner: boolean; canWriteDraft: boolean };
  kind: DerivationKind;
  explicitDraft?: ChatDraftIntent;
}): InheritedPlacement {
  const { source, actor, kind, explicitDraft } = input;
  if (!source.inNamedWork) {
    return { workId: source.workId, draftId: null };
  }
  if (kind === "spawn" && explicitDraft !== undefined) {
    return { workId: source.workId, draftId: explicitDraft };
  }
  if (kind === "fork" && !actor.isOwner && !actor.canWriteDraft) {
    return { workId: source.workId, draftId: null };
  }
  return { workId: source.workId, draftId: source.draftId };
}

export function writeTargetAfterWorkMove(input: {
  fromWorkId: WorkId | null;
  toWorkId: WorkId | null;
  currentTarget: WriteTarget;
}): WriteTarget {
  return input.fromWorkId === input.toWorkId ? input.currentTarget : null;
}
