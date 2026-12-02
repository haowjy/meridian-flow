import { t } from "@lingui/core/macro";
import {
  type AgentFileStatus,
  type AgentFinding,
  type AgentLevel,
  shownFindings,
} from "@meridian/contracts/agents";

export function findingSentence(finding: AgentFinding): string {
  const key = finding.path.map(String).join(".");
  switch (finding.code) {
    case "field.unknown":
      if (key) return t`${key} isn't a known key, so it has no effect`;
      break;
    case "toml.invalid": {
      const at = /line (\d+), column (\d+)/.exec(finding.message);
      return at
        ? t`mars.toml: invalid TOML at line ${at[1]}, column ${at[2]}`
        : t`mars.toml: invalid TOML`;
    }
  }
  return finding.message;
}

export const findingsOfFile = (findings: readonly AgentFinding[], file: string) =>
  shownFindings(findings).filter((finding) => finding.file === file);

export type FileTrouble =
  | { kind: "errors" | "unavailable"; problems: string[] }
  | { kind: "hidden"; by: AgentLevel }
  | { kind: "notes"; notes: string[] };

export function fileTrouble(
  file: AgentFileStatus | null | undefined,
  findings: readonly AgentFinding[] = [],
): FileTrouble | null {
  const errors = findings.filter((finding) => finding.severity === "error");
  if (errors.length) return { kind: "errors", problems: errors.map(findingSentence) };
  if (file?.unavailableReasons.length)
    return { kind: "unavailable", problems: file.unavailableReasons };
  if (file?.hiddenBy) return { kind: "hidden", by: file.hiddenBy };
  const warnings = [
    ...findings.map(findingSentence),
    ...(file?.nameWarnings ?? []).map(findingSentence),
    ...(file?.savedNameWarnings ?? [])
      .filter(
        (finding) => !file?.nameWarnings.some((current) => current.message === finding.message),
      )
      .map((finding) => t`Saved version: ${findingSentence(finding)}`),
  ];
  return warnings.length ? { kind: "notes", notes: warnings } : null;
}
