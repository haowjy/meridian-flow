export type BashFileChange = {
  change: "folder" | "moved" | "deleted" | "created" | "edited";
  path: string;
  from?: string;
  /** The edit handle `undo` takes, e.g. `e14`. */
  edit?: string;
  /** Where the write landed (`draft` or `live`). */
  destination?: "draft" | "live";
  /** Why this change did not land; the others still did. */
  failed?: string;
};

export interface BashResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  files: BashFileChange[];
}
