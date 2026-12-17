export type BashFileChange = {
  change: "folder" | "moved" | "copied" | "deleted" | "created" | "edited";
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

export function isBashResult(value: unknown): value is BashResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.exitCode === "number" &&
    typeof record.stdout === "string" &&
    typeof record.stderr === "string" &&
    Array.isArray(record.files)
  );
}

export function isBashTaskToolResult(value: unknown): value is BashTaskToolResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.taskId === "string" &&
    typeof record.status === "string" &&
    typeof record.monitor === "boolean" &&
    typeof record.command === "string" &&
    typeof record.elapsedMs === "number" &&
    typeof record.silentMs === "number" &&
    typeof record.stdoutTail === "string" &&
    typeof record.stderrTail === "string" &&
    Array.isArray(record.files)
  );
}
