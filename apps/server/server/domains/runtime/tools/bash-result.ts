import type { BashFileChange, BashResult } from "@meridian/contracts/threads";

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
      return file.edit ? `${named} (${file.edit})` : named;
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

export function renderBashResult(result: BashResult): string {
  return [
    result.stdout.replace(/\n$/, ""),
    result.stderr ? `stderr:\n${result.stderr.replace(/\n$/, "")}` : "",
    result.exitCode === 0 ? "" : `exit code ${result.exitCode}`,
    result.hint ?? "",
    ...receipt(result.files),
  ]
    .filter(Boolean)
    .join("\n");
}
