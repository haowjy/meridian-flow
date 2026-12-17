import { plural, t } from "@lingui/core/macro";
import type { ModelList } from "@meridian/contracts/protocol";
import type {
  JsonValue,
  AgentFields as MarsAgentFields,
  SkillFields as MarsSkillFields,
  ModelEntry,
} from "@meridian-flow/mars-schema";
import type { ReadableDefinitionReading } from "./definition-reading";
import { flowUseOf } from "./flow-use";

export type ToolAction = "allow" | "deny" | "ask";
export type SummaryPart = { text: string; muted?: boolean };

export function readAgentModelNames(reading: ReadableDefinitionReading): string[] {
  const fields = reading.fields as Omit<MarsAgentFields, "models"> & {
    models?: (string | ModelEntry)[];
  };
  if (fields.models !== undefined) {
    return fields.models.map((item) => (typeof item === "string" ? item : item.model));
  }
  if (fields.model) return [fields.model];
  return [];
}

export function agentModelsKeyName(reading: ReadableDefinitionReading): "model" | "models" {
  const hasModels = reading.frontmatter.some(([key]) => key === "models");
  const hasModel = reading.frontmatter.some(([key]) => key === "model");
  return hasModel && !hasModels ? "model" : "models";
}

export function readAgentToolRules(reading: ReadableDefinitionReading): [string, ToolAction][] {
  const raw = reading.frontmatter.find(([key]) => key === "tools")?.[1];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  const rules: [string, ToolAction][] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (value === "allow" || value === "deny" || value === "ask") {
      rules.push([key, value]);
    }
  }
  return rules;
}

export function isModelOffered(written: string, modelList: ModelList | undefined): boolean {
  if (!modelList) return true;
  const resolvedId = modelList.aliases[written] ?? written;
  const option = modelList.models.find((item) => item.id === resolvedId);
  return Boolean(option?.available);
}

export function summarizeModels(
  names: readonly string[],
  modelList: ModelList | undefined,
): { parts: SummaryPart[]; muted: boolean } {
  if (names.length === 0) return { parts: [{ text: "—" }], muted: true };
  const offered: string[] = [];
  const unoffered: string[] = [];
  for (const name of names) {
    if (isModelOffered(name, modelList)) offered.push(name);
    else unoffered.push(name);
  }
  const parts: SummaryPart[] = [];
  if (offered.length > 0) parts.push({ text: offered.join(", ") });
  if (unoffered.length > 0) {
    parts.push({ text: t`${unoffered.join(", ")} not in Flow`, muted: true });
  }
  return { parts, muted: false };
}

export function summarizeTools(rules: readonly [string, ToolAction][]): {
  parts: SummaryPart[];
  muted: boolean;
} {
  if (rules.length === 0) return { parts: [{ text: "—" }], muted: true };
  const allowed: string[] = [];
  const denied: string[] = [];
  const ask: string[] = [];
  for (const [key, action] of rules) {
    if (action === "allow") allowed.push(key);
    else if (action === "deny") denied.push(key);
    else ask.push(key);
  }
  const parts: SummaryPart[] = [];
  if (allowed.length > 0) parts.push({ text: `${allowed.join(", ")}: allow` });
  if (denied.length > 0) parts.push({ text: `${denied.join(", ")}: deny` });
  if (ask.length > 0) parts.push({ text: `${ask.join(", ")}: ask` });
  return { parts, muted: false };
}

export function isPlainObject(value: JsonValue): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function summarizeGenericScalar(value: JsonValue): string {
  if (value === null) return "—";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? trimmed.split("\n")[0] : "—";
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    const primitives = value.every(
      (item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean",
    );
    if (primitives) return value.map(String).join(", ");
    return plural(value.length, { one: "# item", other: "# items" });
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return "—";
  const preview = entries
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${summarizeGenericScalar(v)}`)
    .join(", ");
  const extra = entries.length > 3 ? ` +${entries.length - 3}` : "";
  return `${preview}${extra}`;
}

export function summarizeGenericValue(value: JsonValue): { parts: SummaryPart[]; muted: boolean } {
  if (value === null) return { parts: [{ text: "—" }], muted: true };
  if (typeof value === "boolean" || typeof value === "number") {
    return { parts: [{ text: String(value) }], muted: false };
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return { parts: [{ text: "—" }], muted: true };
    return { parts: [{ text: trimmed.split("\n")[0] }], muted: false };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return { parts: [{ text: "—" }], muted: true };
    const primitives = value.every(
      (item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean",
    );
    if (primitives) return { parts: [{ text: value.map(String).join(", ") }], muted: false };
    return {
      parts: [{ text: plural(value.length, { one: "# item", other: "# items" }) }],
      muted: false,
    };
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return { parts: [{ text: "—" }], muted: true };
  const parts: SummaryPart[] = entries
    .slice(0, 3)
    .map(([k, v]) => ({ text: `${k}: ${summarizeGenericScalar(v)}` }));
  if (entries.length > 3) {
    parts.push({ text: `+${entries.length - 3}`, muted: true });
  }
  return { parts, muted: false };
}

export function summarizeAgentCard(
  reading: ReadableDefinitionReading,
  modelList: ModelList | undefined,
): SummaryPart[] {
  const fields = reading.fields as MarsAgentFields;
  const parts: SummaryPart[] = [];

  if (fields.mode === "primary" || fields.mode === "subagent") {
    parts.push({ text: `mode: ${fields.mode}` });
  }

  const models = readAgentModelNames(reading);
  const modelsKey = agentModelsKeyName(reading);
  if (models.length === 1) {
    const first = models[0];
    parts.push({
      text: isModelOffered(first, modelList) ? `${modelsKey}: ${first}` : `${modelsKey}: ${first}`,
    });
  } else if (models.length > 1) {
    parts.push({ text: `${modelsKey}: ${models[0]} +${models.length - 1}` });
  }

  if (fields.effort && fields.effort !== "auto") {
    parts.push({ text: `effort: ${fields.effort}` });
  }

  const skillCount = (fields.skills?.load?.length ?? 0) + (fields.skills?.available?.length ?? 0);
  if (skillCount > 0) {
    parts.push({ text: `skills: ${skillCount}` });
  }

  const subagentCount = fields.subagents?.length ?? 0;
  if (subagentCount > 0) {
    parts.push({ text: `subagents: ${subagentCount}` });
  }

  const rules = readAgentToolRules(reading);
  if (rules.length > 0) {
    parts.push({ text: `tools: ${rules.length}` });
  }

  if (parts.length === 0) {
    return [{ text: fields.name ? `name: ${fields.name}` : "—" }];
  }
  return parts;
}

export function summarizeSkillCard(reading: ReadableDefinitionReading): SummaryPart[] {
  const fields = reading.fields as MarsSkillFields;
  const parts: SummaryPart[] = [
    { text: `model-invocable: ${String(fields["model-invocable"])}` },
    { text: `user-invocable: ${String(fields["user-invocable"])}` },
  ];

  const extraKeys = reading.frontmatter
    .map(([k]) => k)
    .filter(
      (k) =>
        k !== "name" &&
        k !== "description" &&
        k !== "model-invocable" &&
        k !== "user-invocable" &&
        flowUseOf("skill", k) !== "ignores",
    );
  if (extraKeys.length > 0) {
    parts.push({
      text:
        extraKeys.slice(0, 2).join(", ") +
        (extraKeys.length > 2 ? ` +${extraKeys.length - 2}` : ""),
    });
  }

  return parts;
}
