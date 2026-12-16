export type SpaceDocumentStat = {
  updatedAt: string;
  wordCount?: number;
  sizeBytes?: number;
};

export type SpaceDocumentStatsResponse = {
  stats: Record<string, SpaceDocumentStat>;
};
