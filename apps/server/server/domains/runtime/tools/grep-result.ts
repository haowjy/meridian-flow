import { documentViewForResult } from "@meridian/agent-edit";
import type { JsonObject, JsonValue } from "@meridian/contracts/threads";
import type { GrepPassage } from "../../context/index.js";

export interface GrepHit {
  uri: string;
  matches: GrepPassage[];
  matchCount?: number;
  readonly?: boolean;
}

export interface GrepToolResult {
  documentView?: string;
  files: GrepHit[];
  totalFiles: number;
  exact: boolean;
  stopped?: true;
}

const CLEARED_GREP_PASSAGES = "[Cleared at compaction: changed since this grep]";

export function isGrepResult(value: JsonValue | undefined): value is JsonObject {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.totalFiles === "number" &&
    Array.isArray(value.files) &&
    value.files.every(
      (hit) =>
        typeof hit === "object" &&
        hit !== null &&
        !Array.isArray(hit) &&
        typeof hit.uri === "string" &&
        Array.isArray(hit.matches),
    )
  );
}

export function renderGrepResult(value: JsonValue, input: JsonObject): string {
  if (!isGrepResult(value)) return JSON.stringify(value);
  return renderGrepFiles(value as unknown as GrepToolResult, input);
}

export function renderGrepFiles(
  { documentView, files, totalFiles, exact, stopped }: GrepToolResult,
  input: JsonObject,
  cleared: (hit: GrepHit) => boolean = () => false,
): string {
  if (files.length === 0)
    return exact ? "No matches." : "No matches found before the search stopped.";
  const view = documentViewForResult(documentView);
  const verbose = input.verbose === true;
  const mode = input.outputMode ?? input.output_mode;
  const lines = files.map((hit) => {
    const readonly = hit.readonly ? "read-only" : undefined;
    const notes = [
      mode === "count" ||
      (mode !== "files_with_matches" && (hit.matchCount ?? 0) > hit.matches.length)
        ? matches(hit.matchCount ?? 0)
        : undefined,
      readonly,
    ].filter((note) => note !== undefined);
    const address = hit.uri;
    const head = notes.length > 0 ? `${address} (${notes.join(", ")})` : address;
    if (mode === "files_with_matches" || mode === "count") return head;
    if (cleared(hit)) return `${head}\n${CLEARED_GREP_PASSAGES}`;
    const passages = hit.matches.map((passage) => {
      const { text } = view.grepExcerpt(passage, verbose);
      return passage.blockHash ? view.blockLine(passage.blockHash, text) : text;
    });
    return [head, ...passages].join("\n");
  });
  const body = lines.join(mode === "files_with_matches" || mode === "count" ? "\n" : "\n\n");
  if (stopped) return `${body}\n\nThe search stopped before it finished.`;
  return totalFiles > files.length || !exact
    ? `${body}\n\n${files.length} of ${exact ? "" : "at least "}${totalFiles} files.`
    : body;
}

export function renderGrepFileList({ files }: GrepToolResult): string {
  return [
    "[grep passages omitted]",
    ...files.map((hit) =>
      hit.matchCount === undefined ? hit.uri : `${hit.uri} (${matches(hit.matchCount)})`,
    ),
  ].join("\n");
}

function matches(count: number): string {
  return count === 1 ? "1 match" : `${count} matches`;
}
