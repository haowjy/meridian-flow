export type BashFileChange = {
  change: "folder" | "moved" | "deleted" | "created" | "edited";
  path: string;
  from?: string;
  /** The edit handle `undo` takes, e.g. `e14`. */
  edit?: string;
  /** Why this change did not land; the others still did. */
  failed?: string;
};

export interface BashResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  hint?: string;
  files: BashFileChange[];
}
