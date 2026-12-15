import type { AheadMint } from "@meridian/agent-edit/integration";
import type { ImportArea } from "@meridian/contracts";
import type { BlobRef } from "@meridian/project-tree";

export type ImportRevealOriginal = {
  id: string;
  storageUrl: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
};

export type ImportRevealNode = {
  id: string;
  area: ImportArea;
  parentId: string | null;
  name: string;
} & (
  | { kind: "folder" }
  | {
      kind: "document";
      filetype: string;
      aheadMints: readonly AheadMint[];
      original?: ImportRevealOriginal;
    }
  | {
      kind: "file";
      blob: BlobRef;
    }
);

export interface ContextImportReveal {
  /**
   * Joins the caller's transaction. Never refused: a name taken meanwhile becomes a twin, and a
   * destination folder deleted meanwhile stands again (the list's replay). Each document's first
   * text is already in its Live room under its id.
   */
  reveal(input: { projectId: string; nodes: readonly ImportRevealNode[] }): Promise<void>;
}
