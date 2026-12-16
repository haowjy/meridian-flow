export type DraftPendingCount = {
  draftId: string;
  projectId: string;
  workId: string;
  documents: number;
  folders: number;
};

export type WorkDraftPendingCounts = {
  countPendingByOwners(workIds: readonly string[]): Promise<readonly DraftPendingCount[]>;
};
