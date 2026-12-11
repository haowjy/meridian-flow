export interface CopiedFrom {
  uri: string;
  version: "draft" | "live";
  revision: string | null;
}

export interface DocumentCreationMetadata {
  copiedFrom?: CopiedFrom;
}
