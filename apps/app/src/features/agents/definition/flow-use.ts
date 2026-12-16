import type { AgentFields, ModelEntry, SkillFields } from "@meridian-flow/mars-schema";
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
  "cross-family": "ignores",
} as const satisfies Record<keyof AgentFields, FlowUse>;

// `fieldCatalog("skill")` includes `harness-overrides` while `SkillFields` omits it.
export const SKILL_FIELD_FLOW_USE = {
  name: "uses",
  description: "uses",
  license: "describes",
  compatibility: "describes",
  metadata: "describes",
  "model-invocable": "uses",
  "user-invocable": "uses",
  "harness-overrides": "ignores",
} as const satisfies Record<keyof SkillFields | "harness-overrides", FlowUse>;

export const MODEL_ENTRY_FLOW_USE = {
  model: "uses",
  when: "uses",
  "no-fallback": "uses",
  effort: "uses",
  sandbox: "ignores",
  approval: "ignores",
  network: "ignores",
} as const satisfies Record<keyof ModelEntry, FlowUse>;

export function flowUseOf(kind: DefinitionKind, key: string): FlowUse | undefined {
  const table: Record<string, FlowUse> =
    kind === "skill" ? SKILL_FIELD_FLOW_USE : AGENT_FIELD_FLOW_USE;
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

export function modelEntryFlowUseOf(key: string): FlowUse | undefined {
  const table: Record<string, FlowUse> = MODEL_ENTRY_FLOW_USE;
  return Object.hasOwn(table, key) ? table[key] : undefined;
}
