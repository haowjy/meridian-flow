export type DraftPendingCount = {
  draftId: string;
  projectId: string;
  workId: string | null;
  documents: number;
  folders: number;
};

export type WorkDraftPendingCounts = {
  countPendingByOwners(input: {
    workIds: readonly string[];
    draftIds: readonly string[];
  }): Promise<readonly DraftPendingCount[]>;
};
