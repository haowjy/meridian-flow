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

export type BashTaskStatus = "running" | "completed" | "failed" | "stopped" | "timed_out";

export interface BashTaskMeta {
  id: string;
  status: BashTaskStatus;
  monitor: boolean;
  startedAt: string;
  endedAt?: string;
}

export interface BashResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  files: BashFileChange[];
  task?: BashTaskMeta;
}

export interface BashTaskToolResult {
  taskId: string;
  status: BashTaskStatus;
  monitor: boolean;
  command: string;
  elapsedMs: number;
  silentMs: number;
  exitCode?: number;
  stdoutTail: string;
  stderrTail: string;
  files: BashFileChange[];
}
