import type { DraftId, ThreadId, WorkId } from "../ids.js";

export type DraftCounts = {
  pendingDocumentCount: number;
  pendingFolderCount: number;
};

export type WorkDraft = DraftCounts & {
  id: DraftId;
  workId: WorkId;
  number: number;
  name: string | null;
  createdAt: string;
};

export type WorkDraftsResponse = { drafts: WorkDraft[] };

export type DraftCommandResult = {
  status: "done";
  draft: WorkDraft | null;
};

export type ChatPlacementRequest =
  | { workId: WorkId | null }
  | { draftId: DraftId | null; create?: true; workId?: WorkId };
export type SetChatDraftResult = {
  status: "done";
  threadId: ThreadId;
  workId: WorkId | null;
  previousWorkId: WorkId | null;
  draftId: DraftId | null;
  draft?: WorkDraft;
};

export function workDraftName(draft: Pick<WorkDraft, "name" | "number">): string {
  return draft.name ?? `Draft ${draft.number}`;
}

/**
 * Model-facing draft label: always includes the stable per-Work number, plus the custom name
 * when renamed (e.g. `Draft 2` or `Draft 2 ("Alt")`).
 */
export function modelDraftLabel(draft: Pick<WorkDraft, "name" | "number">): string {
  const label = workDraftName(draft);
  return draft.name ? `Draft ${draft.number} (${JSON.stringify(label)})` : label;
}

export type DraftReferenceMatch<D extends Pick<WorkDraft, "id" | "number" | "name">> =
  | { kind: "auto" }
  | { kind: "fresh" }
  | { kind: "matched"; draft: D }
  | { kind: "ambiguous"; matches: D[] }
  | { kind: "not_found" };

const DRAFT_NUMBER_PATTERN = /^(?:draft\s*)?#?(\d+)$/i;
const AUTO_APPLY_ALIASES = new Set(["auto", "auto-apply", "live", "direct"]);

export function matchDraftReference<D extends Pick<WorkDraft, "id" | "number" | "name">>(
  reference: string | number,
  drafts: readonly D[],
): DraftReferenceMatch<D> {
  const raw = String(reference).trim();
  if (AUTO_APPLY_ALIASES.has(raw.toLowerCase())) return { kind: "auto" };
  if (raw.toLowerCase() === "new") return { kind: "fresh" };
  const numberMatch = DRAFT_NUMBER_PATTERN.exec(raw);
  if (numberMatch) {
    const n = Number(numberMatch[1]);
    if (Number.isSafeInteger(n) && n >= 1) {
      const byNumber = drafts.find((draft) => draft.number === n);
      if (byNumber) return { kind: "matched", draft: byNumber };
    }
  }
  const lowered = raw.toLowerCase();
  const byName = drafts.filter(
    (draft) => draft.name !== null && draft.name.trim().toLowerCase() === lowered,
  );
  if (byName.length === 1) return { kind: "matched", draft: byName[0] };
  if (byName.length > 1) return { kind: "ambiguous", matches: byName };
  return { kind: "not_found" };
}

export function noWorkDraftsMessage(
  subject: string,
  nextStep = 'To use a draft, switch to a Work with work switch (creating one with work create first if needed), then run work write_into "new".',
): string {
  return `A chat not in a Work has no drafts; ${subject} uses Auto-apply (edits land live). ${nextStep}`;
}

export function ambiguousDraftMessage(
  requested: string,
  matches: readonly string[],
  stay: string,
): string {
  return `${JSON.stringify(requested)} matches more than one draft (${matches.join(", ")}); ${stay}. Pass the draft number instead.`;
}

export function draftNotFoundMessage(requested: string, stay: string, nextStep?: string): string {
  const base = `No draft matched ${JSON.stringify(requested)}; ${stay}.`;
  return nextStep ? `${base} ${nextStep}` : base;
}
