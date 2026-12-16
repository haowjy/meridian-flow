import type { AgentFields, SkillFields } from "@meridian-flow/mars-schema";
import type { DefinitionKind } from "./definition-reading";

export type FlowUse = "uses" | "ignores" | "describes";

export const AGENT_FIELD_FLOW_USE = {
  name: "uses",
  description: "uses",
  harness: "ignores",
  model: "uses",
  models: "uses",
  mode: "uses",
  "model-invocable": "uses",
  "user-invocable": "uses",
  approval: "ignores",
  sandbox: "ignores",
  network: "ignores",
  "network-allow": "ignores",
  "network-deny": "ignores",
  effort: "uses",
  skills: "uses",
  subagents: "uses",
  tools: "uses",
  "harness-overrides": "ignores",
  "model-policies": "uses",
} as const satisfies Record<keyof AgentFields, FlowUse>;

export const SKILL_FIELD_FLOW_USE = {
  name: "uses",
  description: "uses",
  license: "describes",
  compatibility: "describes",
  metadata: "describes",
  "model-invocable": "uses",
  "user-invocable": "uses",
} as const satisfies Record<keyof SkillFields, FlowUse>;

export function flowUseOf(kind: DefinitionKind, key: string): FlowUse | undefined {
  const table: Record<string, FlowUse> =
    kind === "skill" ? SKILL_FIELD_FLOW_USE : AGENT_FIELD_FLOW_USE;
  return Object.hasOwn(table, key) ? table[key] : undefined;
}
