import { type SourceOwnerHandle, sourceAddress } from "@meridian/contracts/protocol";

export function resultsUriForSourcePath(
  authority: Exclude<SourceOwnerHandle, { kind: "contextual" }>,
  rootThreadId: string,
  sourcePath: string,
): string {
  const normalized = sourcePath.replace(/^\/+/, "");
  const runPrefix = `runs/${rootThreadId}/`;
  const relative = normalized.startsWith(runPrefix)
    ? normalized.slice(runPrefix.length)
    : normalized;
  return sourceAddress("scratch", `results/${relative}`, authority).normalized;
}

export function objectStoreKeyForResult(
  projectId: string,
  rootThreadId: string,
  resultId: string,
  sourcePath: string,
): string {
  const baseName = sourcePath.replace(/^\/+/, "").split("/").pop() ?? "artifact";
  return `results/${projectId}/${rootThreadId}/${resultId}/${baseName}`;
}
