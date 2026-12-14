import type { BashFileChange, BashResult, JsonValue } from "@meridian/contracts/threads";
import { isInvalidArgumentsResult, renderInvalidArguments } from "./invalid-arguments.js";

const VERBS: Record<BashFileChange["change"], string> = {
  edited: "Edited",
  created: "Created",
  moved: "Moved",
  deleted: "Deleted",
  folder: "Created folder",
};

function receipt(files: readonly BashFileChange[]): string[] {
  const lines: string[] = [];
  for (const change of Object.keys(VERBS) as BashFileChange["change"][]) {
    const done = files.filter((file) => file.change === change && !file.failed);
    if (done.length === 0) continue;
    const items = done.map((file) => {
      const named = file.from ? `${file.from} → ${file.path}` : file.path;
      const meta = [file.edit, file.destination].filter(Boolean).join(", ");
      return meta ? `${named} (${meta})` : named;
    });
    const noun =
      change === "folder" ? "" : done.length === 1 ? " 1 file:" : ` ${done.length} files:`;
    lines.push(`${VERBS[change]}${noun} ${items.join(", ")}.`);
  }
  const failed = files.filter((file) => file.failed);
  if (failed.length > 0)
    lines.push(`Not saved: ${failed.map((file) => `${file.path} (${file.failed})`).join("; ")}.`);
  return lines;
}

function isBashResult(value: JsonValue): value is JsonValue & BashResult {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.stdout === "string" &&
    typeof value.stderr === "string" &&
    typeof value.exitCode === "number" &&
    Array.isArray(value.files)
  );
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
  return [
    result.stdout.replace(/\n$/, ""),
    result.stderr ? `stderr:\n${result.stderr.replace(/\n$/, "")}` : "",
    result.exitCode === 0 ? "" : `exit code ${result.exitCode}`,
    ...receipt(result.files),
  ]
    .filter(Boolean)
    .join("\n");
}
