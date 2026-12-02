import {
  DEFAULT_AGENT_PERMISSION,
  type ResolvedAgentConfiguration,
} from "@meridian/contracts/agents";
import type { ModelPolicyRule } from "@meridian-flow/mars-schema";
import picomatch from "picomatch";
import type { NormalizedAgentMetadata } from "./compile-package.js";

export interface OfferedModel {
  id: string;
  displayName: string;
}

export interface AgentModels {
  modelFor(named?: string): string | undefined;
  modelUnavailable?(model: string): string[];
  offeredModels?: readonly OfferedModel[];
}

export interface ModelChoice {
  model: string;
  modelName?: string;
}

type ModelSettings = Pick<
  ResolvedAgentConfiguration,
  "model" | "modelName" | "effort" | "permission"
>;

const offered = (models: AgentModels, model: string) =>
  (models.modelUnavailable?.(model).length ?? 0) === 0;

function matches(rule: ModelPolicyRule, { model, modelName }: ModelChoice): boolean {
  const { match } = rule;
  if ("model" in match) return match.model === model;
  if ("alias" in match) return match.alias === modelName;
  return picomatch.isMatch(model, match["model-glob"], { dot: true });
}

function namedChoice(models: AgentModels, name: string): ModelChoice {
  return { model: models.modelFor(name) ?? name, modelName: name };
}

export function chooseAgentModel(
  meta: NormalizedAgentMetadata,
  models: AgentModels,
  override?: string | null,
): ModelChoice | undefined {
  if (override != null) return namedChoice(models, override);
  const own = meta.model === undefined ? models.modelFor() : namedChoice(models, meta.model);
  const choice = typeof own === "string" ? { model: own } : own;
  if (choice && offered(models, choice.model)) return choice;
  for (const rule of meta["model-policies"] ?? []) {
    if (rule["no-fallback"]) continue;
    const { match } = rule;
    const candidate =
      "model" in match
        ? { model: match.model, modelName: match.model }
        : "alias" in match
          ? namedChoice(models, match.alias)
          : undefined;
    if (candidate && offered(models, candidate.model)) return candidate;
  }
  return choice;
}

export function modelSettings(
  meta: NormalizedAgentMetadata,
  choice: ModelChoice,
  effort?: string | null,
): ModelSettings {
  const policy = meta["model-policies"]?.find((rule) => matches(rule, choice));
  return settingsOf(meta, choice, policy, effort);
}

function settingsOf(
  meta: NormalizedAgentMetadata,
  choice: ModelChoice,
  policy?: ModelPolicyRule,
  effort?: string | null,
): ModelSettings {
  const requested = effort ?? policy?.override?.effort ?? meta.effort;
  return {
    model: choice.model,
    ...(meta["model-policies"]?.length && choice.modelName !== undefined
      ? { modelName: choice.modelName }
      : {}),
    ...(requested !== undefined && requested !== "auto" ? { effort: requested } : {}),
    permission:
      policy?.override?.sandbox === "read-only"
        ? "read"
        : (meta.permission ?? DEFAULT_AGENT_PERMISSION),
  };
}

export function pickerModelChoice({ id, displayName }: OfferedModel): ModelChoice {
  return { model: id, modelName: displayName };
}

export function pickerModelDefaults(
  meta: NormalizedAgentMetadata,
  models: readonly OfferedModel[],
) {
  const rules = meta["model-policies"];
  if (!rules?.length) return undefined;
  return models.map((model) => {
    const choice = pickerModelChoice(model);
    const ruleIndex = rules.findIndex((rule) => matches(rule, choice));
    const rule = rules[ruleIndex];
    return {
      model: model.id,
      effort: settingsOf(meta, choice, rule).effort ?? null,
      mark: rule ? { ruleIndex, when: rule.when ?? null } : null,
    };
  });
}

export function unmatchedPolicies(meta: NormalizedAgentMetadata, models: readonly OfferedModel[]) {
  return (meta["model-policies"] ?? []).flatMap((rule, index) => {
    if (models.some((model) => matches(rule, pickerModelChoice(model)))) return [];
    const { match } = rule;
    const name =
      "model" in match ? match.model : "alias" in match ? match.alias : match["model-glob"];
    return [{ index, name }];
  });
}
