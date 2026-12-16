import type { DraftId, ThreadId, WorkId } from "../ids.js";

export type DraftCounts = {
  pendingDocumentCount: number;
  pendingFolderCount: number;
};

export type WorkDraft = DraftCounts & {
  id: DraftId;
  workId: WorkId;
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
  draftId: DraftId;
};

export type ProjectDraft = Omit<WorkDraft, "workId"> & { workId: WorkId | null };
export type ProjectDraftsResponse = { drafts: ProjectDraft[] };

export const UNNAMED_DRAFT_LABEL = "Unnamed draft";

export function workDraftName(draft: Pick<WorkDraft, "name" | "isDefault">): string {
  return draft.name ?? (draft.isDefault ? "Main draft" : "Untitled draft");
}
