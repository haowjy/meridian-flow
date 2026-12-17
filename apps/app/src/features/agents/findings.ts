import { t } from "@lingui/core/macro";
import {
  type AgentFileStatus,
  type AgentFinding,
  type AgentsLevel,
  shownFindings,
} from "@meridian/contracts/agents";

export function findingSentence(finding: AgentFinding): string {
  return findingSentenceAt(finding);
}

export function findingSentenceAt(finding: AgentFinding, level?: AgentsLevel): string {
  const key = finding.path.map(String).join(".");
  switch (finding.code) {
    case "flow.dependency-missing": {
      const name = typeof finding.path[1] === "string" ? finding.path[1] : undefined;
      if (name) {
        if (level === "project") return t`Needs ${name}, which isn't in This Space.`;
        if (level === "user") return t`Needs ${name}, which isn't in All my Spaces.`;
        return t`Needs ${name}, which isn't installed here.`;
      }
      break;
    }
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

export function groupedFindings(findings: readonly AgentFinding[]) {
  const errors = new Map<string, AgentFinding[]>();
  const missingDependencies: AgentFinding[] = [];
  const warnings = new Map<string, Set<string>>();
  for (const finding of shownFindings(findings)) {
    if (finding.severity === "error") {
      const own = errors.get(finding.file);
      if (own) own.push(finding);
      else errors.set(finding.file, [finding]);
    } else if (finding.code === "flow.dependency-missing") {
      if (!missingDependencies.some((item) => item.message === finding.message)) {
        missingDependencies.push(finding);
      }
    } else {
      const sentence = findingSentence(finding);
      const files = warnings.get(sentence);
      if (files) files.add(finding.file);
      else warnings.set(sentence, new Set([finding.file]));
    }
  }
  return { errors, missingDependencies, warnings };
}

export type FileTrouble =
  | { kind: "errors" | "unavailable"; problems: string[] }
  | { kind: "hidden"; by: AgentsLevel }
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
    ...findings.map((finding) => findingSentenceAt(finding, file?.level)),
    ...(file?.nameWarnings ?? []).map((finding) => findingSentenceAt(finding, file?.level)),
    ...(file?.savedNameWarnings ?? [])
      .filter(
        (finding) => !file?.nameWarnings.some((current) => current.message === finding.message),
      )
      .map((finding) => t`Saved version: ${findingSentenceAt(finding, file?.level)}`),
  ];
  return warnings.length ? { kind: "notes", notes: warnings } : null;
}
