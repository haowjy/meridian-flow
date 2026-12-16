import type { AgentFinding } from "@meridian/contracts/agents";
import { useMemo, useRef } from "react";
import type { DefinitionKind, ReadableDefinitionReading } from "./definition-reading";

export type AnchoredFindings = ReadonlyMap<string, readonly AgentFinding[]>;

const EMPTY_ANCHORED: AnchoredFindings = new Map();

export const SKILL_OWNED_KEYS = new Set([
  "name",
  "description",
  "model-invocable",
  "user-invocable",
]);

export const AGENT_OWNED_KEYS = new Set([
  "name",
  "description",
  "mode",
  "user-invocable",
  "model",
  "models",
  "effort",
  "skills",
  "subagents",
  "tools",
]);

function modelNameOf(entry: unknown): string | null {
  if (typeof entry === "string") return entry;
  if (entry && typeof entry === "object" && "model" in entry) {
    const model = (entry as { model?: unknown }).model;
    if (typeof model === "string") return model;
  }
  return null;
}

function resolveFindingAnchor(
  finding: AgentFinding,
  reading: ReadableDefinitionReading | null,
  ownedKeys: ReadonlySet<string>,
): string | null {
  const [head, second, third] = finding.path;
  if (head === undefined) return null;
  const key = String(head);
  if (!ownedKeys.has(key)) return `field:${key}`;

  if (reading) {
    const rawValue = reading.frontmatter.find(([k]) => k === key)?.[1];
    if (key === "models" && typeof second === "number" && Array.isArray(rawValue)) {
      const name = modelNameOf(rawValue[second]);
      if (name) return `model:${name}`;
    }
    if (key === "skills") {
      if (
        (second === "load" || second === "available") &&
        typeof third === "number" &&
        rawValue &&
        typeof rawValue === "object" &&
        !Array.isArray(rawValue)
      ) {
        const list = (rawValue as Record<string, unknown>)[second];
        if (Array.isArray(list) && typeof list[third] === "string") {
          return `skills.${second}:${list[third]}`;
        }
      }
      if (
        typeof second === "number" &&
        Array.isArray(rawValue) &&
        typeof rawValue[second] === "string"
      ) {
        return `skills.load:${rawValue[second]}`;
      }
    }
    if (key === "subagents" && typeof second === "number" && Array.isArray(rawValue)) {
      const name = rawValue[second];
      if (typeof name === "string") return `subagents:${name}`;
    }
    if (key === "tools" && rawValue && typeof rawValue === "object" && !Array.isArray(rawValue)) {
      if (typeof second === "number") {
        const ruleKey = Object.keys(rawValue)[second];
        if (ruleKey !== undefined) return `tools:${ruleKey}`;
      } else if (typeof second === "string") {
        return `tools:${second}`;
      }
    }
  }

  return `field:${key}`;
}

export function anchorFindings(
  findings: readonly AgentFinding[],
  reading: ReadableDefinitionReading | null,
  kind: DefinitionKind,
  ownedKeys: ReadonlySet<string> = kind === "skill" ? SKILL_OWNED_KEYS : AGENT_OWNED_KEYS,
): AnchoredFindings {
  if (findings.length === 0) return EMPTY_ANCHORED;
  const map = new Map<string, AgentFinding[]>();
  for (const finding of findings) {
    const anchor = resolveFindingAnchor(finding, reading, ownedKeys);
    if (!anchor) continue;
    const list = map.get(anchor);
    if (list) list.push(finding);
    else map.set(anchor, [finding]);
  }
  return map;
}

/**
 * Resolves server findings against the reading when a new findings batch arrives,
 * and holds those row identities across subsequent local reorders/adds/removes
 * until the next server findings result replaces the set.
 */
export function useAnchoredFindings(
  findings: readonly AgentFinding[],
  reading: ReadableDefinitionReading | null,
  kind: DefinitionKind,
  ownedKeys?: ReadonlySet<string>,
): AnchoredFindings {
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const findingsKey = useMemo(
    () =>
      findings.map((f) => `${f.code}|${f.severity}|${f.path.join(".")}|${f.message}`).join("\n"),
    [findings],
  );
  const findingsRef = useRef(findings);
  findingsRef.current = findings;
  return useMemo(() => {
    void findingsKey;
    return anchorFindings(findingsRef.current, readingRef.current, kind, ownedKeys);
  }, [findingsKey, kind, ownedKeys]);
}
