import {
  type BashFileChange,
  type BashResult,
  isBashResult,
  isBashTaskToolResult,
  type JsonValue,
} from "@meridian/contracts/threads";
import { isInvalidArgumentsResult, renderInvalidArguments } from "./invalid-arguments.js";

const VERBS: Record<BashFileChange["change"], string> = {
  edited: "Edited",
  created: "Created",
  moved: "Moved",
  copied: "Copied",
  deleted: "Deleted",
  folder: "Created folder",
};

function formatItems(done: readonly BashFileChange[]): string {
  return done
    .map((file) => {
      const named = file.from ? `${file.from} → ${file.path}` : file.path;
      const meta = [file.edit, file.destination].filter(Boolean).join(", ");
      return meta ? `${named} (${meta})` : named;
    })
    .join(", ");
}

function receipt(files: readonly BashFileChange[]): string[] {
  const lines: string[] = [];
  for (const change of Object.keys(VERBS) as BashFileChange["change"][]) {
    const done = files.filter((file) => file.change === change && !file.failed);
    if (done.length === 0) continue;
    if (change === "folder") {
      lines.push(`${VERBS[change]} ${formatItems(done)}.`);
      continue;
    }
    const folders = done.filter((file) => file.path.endsWith("/"));
    const regular = done.filter((file) => !file.path.endsWith("/"));
    if (folders.length > 0) {
      const noun = folders.length === 1 ? " folder" : ` ${folders.length} folders:`;
      lines.push(`${VERBS[change]}${noun} ${formatItems(folders)}.`);
    }
    if (regular.length > 0) {
      const noun = regular.length === 1 ? " 1 file:" : ` ${regular.length} files:`;
      lines.push(`${VERBS[change]}${noun} ${formatItems(regular)}.`);
    }
  }
  const failed = files.filter((file) => file.failed);
  if (failed.length > 0)
    lines.push(`Not saved: ${failed.map((file) => `${file.path} (${file.failed})`).join("; ")}.`);
  return lines;
}

/** Renders a run, or the error a call that never ran returns (bad arguments, stopped). */
export function renderBashResult(value: JsonValue): string {
  if (isInvalidArgumentsResult(value)) return renderInvalidArguments("bash", value.issues);
  if (!isBashResult(value)) {
    const message =
      typeof value === "object" && value !== null && !Array.isArray(value) ? value.message : null;
    return typeof message === "string" ? message : JSON.stringify(value);
  }
  const result: BashResult = value;
  if (result.task?.status === "running") {
    return [
      result.stdout.replace(/\n$/, ""),
      result.stderr ? `stderr:\n${result.stderr.replace(/\n$/, "")}` : "",
      `[Running in background — taskId: ${result.task.id}, monitor: ${result.task.monitor ? "on" : "off"}. Use bash_task to check status, wait, stop, or unmonitor.]`,
    ]
      .filter(Boolean)
      .join("\n");
  }
  const taskNote =
    result.task?.status === "stopped"
      ? "Task stopped."
      : result.task?.status === "timed_out"
        ? "Task timed out."
        : "";
  return [
    result.stdout.replace(/\n$/, ""),
    result.stderr ? `stderr:\n${result.stderr.replace(/\n$/, "")}` : "",
    result.exitCode === 0 ? "" : `exit code ${result.exitCode}`,
    taskNote,
    ...receipt(result.files),
  ]
    .filter(Boolean)
    .join("\n");
}

export function renderBashTaskResult(value: JsonValue): string {
  if (isInvalidArgumentsResult(value)) return renderInvalidArguments("bash_task", value.issues);
  if (!isBashTaskToolResult(value)) {
    const message =
      typeof value === "object" && value !== null && !Array.isArray(value) ? value.message : null;
    return typeof message === "string" ? message : JSON.stringify(value);
  }
  const elapsedSec = Math.round(value.elapsedMs / 1_000);
  const silentSec = Math.round(value.silentMs / 1_000);
  const header = [
    `taskId: ${value.taskId}`,
    `status: ${value.status}`,
    `monitor: ${value.monitor ? "on" : "off"}`,
    `elapsed: ${elapsedSec}s`,
    ...(value.status === "running" ? [`silent: ${silentSec}s`] : []),
    ...(value.exitCode !== undefined ? [`exitCode: ${value.exitCode}`] : []),
  ].join(" | ");
  return [
    header,
    value.stdoutTail ? value.stdoutTail.replace(/\n$/, "") : "",
    value.stderrTail ? `stderr:\n${value.stderrTail.replace(/\n$/, "")}` : "",
    ...receipt(value.files),
  ]
    .filter(Boolean)
    .join("\n");
}
