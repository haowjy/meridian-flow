import { t } from "@lingui/core/macro";
import {
  type AgentFileStatus,
  type AgentFinding,
  type AgentLevel,
  shownFindings,
} from "@meridian/contracts/agents";

const quoted = (message: string) => /"([^"]+)"|`([^`]+)`/.exec(message)?.slice(1).find(Boolean);

export function findingSentence(finding: AgentFinding): string {
  const key = finding.path.map(String).join(".");
  const name = quoted(finding.message);
  switch (finding.code) {
    case "field.type":
    case "field.value":
      if (key === "model") return t`model must be a model's name, like model: sonnet.`;
      break;
    case "field.unknown":
      if (key) return t`${key} isn't a known key, so it has no effect`;
      break;
    case "flow.skill-missing": {
      const skill = name;
      if (skill) return t`No skill is named ${skill} in this package.`;
      break;
    }
    case "flow.subagent-missing":
      if (name) return t`No Agent named ${name} is in this package.`;
      break;
    case "flow.subagent-unavailable":
      if (name) return t`Its subagent ${name} is unavailable.`;
      break;
    case "toml.invalid": {
      const at = /line (\d+), column (\d+)/.exec(finding.message);
      return at
        ? t`mars.toml: invalid TOML at line ${at[1]}, column ${at[2]}`
        : t`mars.toml: invalid TOML`;
    }
    case "flow.package-not-schema-1":
      return t`mars.toml needs schema = 1 under [package].`;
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
  return findings.length ? { kind: "notes", notes: findings.map(findingSentence) } : null;
}
