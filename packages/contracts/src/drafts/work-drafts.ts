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
  isDefault: boolean;
  createdAt: string;
};

export type WorkDraftsResponse = { drafts: WorkDraft[] };

export type DraftDeleteMoved = {
  draftId: DraftId;
  deletedAt: string;
  fallback: DraftId;
  chats: ThreadId[];
};

export type DraftCommandResult = {
  status: "done";
  draft: WorkDraft | null;
  moved?: DraftDeleteMoved;
};

export type ChatPlacementRequest = { draftId: DraftId } | { workId: WorkId | null };
export type SetChatDraftResult = {
  status: "done";
  threadId: ThreadId;
  workId: WorkId | null;
  draftId: DraftId | null;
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
  | { kind: "fresh" }
  | { kind: "matched"; draft: D }
  | { kind: "ambiguous"; matches: D[] }
  | { kind: "not_found" };

const DRAFT_NUMBER_PATTERN = /^(?:draft\s*)?#?(\d+)$/i;

export function matchDraftReference<D extends Pick<WorkDraft, "id" | "number" | "name">>(
  reference: string | number,
  drafts: readonly D[],
): DraftReferenceMatch<D> {
  const raw = String(reference).trim();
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
