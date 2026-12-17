import { plural, t } from "@lingui/core/macro";
import type { ModelList } from "@meridian/contracts/protocol";
import type {
  JsonValue,
  AgentFields as MarsAgentFields,
  SkillFields as MarsSkillFields,
  ModelEntry,
} from "@meridian-flow/mars-schema";
import { reasoningName } from "../AgentPicker";
import type { ReadableDefinitionReading } from "./definition-reading";
import { flowUseOf } from "./flow-use";

export type ToolAction = "allow" | "deny" | "ask";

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

export function summarizeRole(mode: string | null | undefined): { text: string; muted: boolean } {
  if (mode === "primary") return { text: t`In the chat picker`, muted: false };
  if (mode === "subagent") return { text: t`Other Agents can call it`, muted: false };
  return { text: t`Both`, muted: true };
}

export function summarizeModels(
  names: readonly string[],
  modelList: ModelList | undefined,
): { text: string; muted: boolean } {
  if (names.length === 0) return { text: t`Flow default`, muted: true };
  const offered: string[] = [];
  const unoffered: string[] = [];
  for (const name of names) {
    if (isModelOffered(name, modelList)) offered.push(name);
    else unoffered.push(name);
  }
  const parts: string[] = [];
  if (offered.length > 0) parts.push(offered.join(", "));
  if (unoffered.length > 0) parts.push(t`${unoffered.join(", ")} not in Flow`);
  return { text: parts.join(" · "), muted: false };
}

export function summarizeReasoning(effort: string | null | undefined): {
  text: string;
  muted: boolean;
} {
  if (!effort || effort === "auto") return { text: t`Auto`, muted: true };
  return { text: reasoningName(effort), muted: false };
}

export function summarizeSkills(
  load: readonly string[],
  available: readonly string[],
): { text: string; muted: boolean } {
  if (load.length === 0 && available.length === 0) return { text: t`None`, muted: true };
  const parts: string[] = [];
  if (load.length > 0) {
    parts.push(
      load.length <= 3
        ? t`${load.join(", ")} (loaded)`
        : plural(load.length, { one: "# loaded", other: "# loaded" }),
    );
  }
  if (available.length > 0) {
    parts.push(
      available.length <= 3
        ? t`${available.join(", ")} (available)`
        : plural(available.length, { one: "# available", other: "# available" }),
    );
  }
  return { text: parts.join(" · "), muted: false };
}

export function summarizeSubagents(subagents: readonly string[]): {
  text: string;
  muted: boolean;
} {
  if (subagents.length === 0) return { text: t`Nobody`, muted: true };
  return { text: subagents.join(", "), muted: false };
}

export function summarizeTools(rules: readonly [string, ToolAction][]): {
  text: string;
  muted: boolean;
} {
  if (rules.length === 0) return { text: t`All allowed`, muted: true };
  const allowed: string[] = [];
  const denied: string[] = [];
  const ask: string[] = [];
  for (const [key, action] of rules) {
    if (action === "allow") allowed.push(key);
    else if (action === "deny") denied.push(key);
    else ask.push(key);
  }
  const parts: string[] = [];
  if (allowed.length > 0) parts.push(t`${allowed.join(", ")} allowed`);
  if (denied.length > 0) parts.push(t`${denied.join(", ")} denied`);
  if (ask.length > 0) parts.push(t`${ask.join(", ")} ask`);
  return { text: parts.join(" · "), muted: false };
}

export function isPlainObject(value: JsonValue): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function summarizeGenericValue(value: JsonValue): { text: string; muted: boolean } {
  if (value === null) return { text: t`Empty`, muted: true };
  if (typeof value === "boolean") return { text: value ? t`Yes` : t`No`, muted: false };
  if (typeof value === "number") return { text: String(value), muted: false };
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return { text: t`Empty`, muted: true };
    const firstLine = trimmed.split("\n")[0];
    return { text: firstLine, muted: false };
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return { text: t`Empty`, muted: true };
    const primitives = value.every(
      (item) => typeof item === "string" || typeof item === "number" || typeof item === "boolean",
    );
    if (primitives) return { text: value.map(String).join(", "), muted: false };
    return {
      text: plural(value.length, { one: "# item", other: "# items" }),
      muted: false,
    };
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return { text: t`Empty`, muted: true };
  const preview = entries
    .slice(0, 3)
    .map(([k, v]) => `${k}: ${summarizeGenericValue(v).text}`)
    .join(" · ");
  const extra = entries.length > 3 ? ` +${entries.length - 3}` : "";
  return { text: `${preview}${extra}`, muted: false };
}

export function summarizeAgentCard(
  reading: ReadableDefinitionReading,
  modelList: ModelList | undefined,
): string {
  const fields = reading.fields as MarsAgentFields;
  const parts: string[] = [];

  if (fields.mode === "primary") parts.push(t`In the chat picker`);
  else if (fields.mode === "subagent") parts.push(t`Other Agents can call it`);

  const models = readAgentModelNames(reading);
  if (models.length === 1) {
    const first = models[0];
    parts.push(isModelOffered(first, modelList) ? first : t`${first} (not in Flow)`);
  } else if (models.length > 1) {
    const rest = models.length - 1;
    parts.push(
      plural(rest, {
        one: `${models[0]} +# model`,
        other: `${models[0]} +# models`,
      }),
    );
  }

  if (fields.effort && fields.effort !== "auto") {
    parts.push(reasoningName(fields.effort));
  }

  const skillCount = (fields.skills?.load?.length ?? 0) + (fields.skills?.available?.length ?? 0);
  if (skillCount > 0) {
    parts.push(plural(skillCount, { one: "# skill", other: "# skills" }));
  }

  const subagentCount = fields.subagents?.length ?? 0;
  if (subagentCount > 0) {
    parts.push(plural(subagentCount, { one: "Calls # Agent", other: "Calls # Agents" }));
  }

  const rules = readAgentToolRules(reading);
  if (rules.length > 0) {
    const allowed = rules.filter(([, a]) => a === "allow").map(([k]) => k);
    const denied = rules.filter(([, a]) => a === "deny").map(([k]) => k);
    if (allowed.length > 0 && denied.length === 0 && allowed.length <= 2) {
      parts.push(t`${allowed.join(", ")} allowed`);
    } else if (denied.length > 0 && allowed.length === 0 && denied.length <= 2) {
      parts.push(t`${denied.join(", ")} denied`);
    } else if (allowed.length === 1 && denied.length > 0) {
      parts.push(t`${allowed[0]} allowed`);
    } else {
      parts.push(plural(rules.length, { one: "# tool rule", other: "# tool rules" }));
    }
  }

  if (parts.length === 0) {
    return fields.name || t`Default settings`;
  }
  return parts.join(" · ");
}

export function summarizeSkillCard(reading: ReadableDefinitionReading): string {
  const fields = reading.fields as MarsSkillFields;
  const parts: string[] = [];

  if (fields["model-invocable"]) parts.push(t`Agents use it when it fits`);
  else parts.push(t`Only when you start it`);

  if (fields["user-invocable"]) parts.push(t`You can start it with /`);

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
    parts.push(
      extraKeys.slice(0, 2).join(", ") + (extraKeys.length > 2 ? ` +${extraKeys.length - 2}` : ""),
    );
  }

  return parts.join(" · ");
}
