import {
  DEFAULT_AGENT_PERMISSION,
  type ResolvedAgentConfiguration,
} from "@meridian/contracts/agents";
import { effortLevels, type ModelPolicyRule } from "@meridian-flow/mars-schema";
import picomatch from "picomatch";
import type { NormalizedAgentMetadata } from "./compile-package.js";

export interface OfferedModel {
  id: string;
  displayName: string;
}

export interface AgentModels {
  modelFor(named?: string): string | undefined;
  modelUnavailable(model: string): string[];
  offeredModels: readonly OfferedModel[];
}

export type ModelMetadata = Pick<
  NormalizedAgentMetadata,
  "model" | "effort" | "permission" | "model-policies"
>;

export interface ModelChoice {
  model: string;
  modelName?: string;
}

const efforts = new Set<string>(effortLevels());

export function invocationEffort(effort: string | undefined): string | undefined {
  return effort !== undefined && efforts.has(effort) ? effort : undefined;
}

type ModelSettings = Pick<
  ResolvedAgentConfiguration,
  "model" | "modelName" | "effort" | "permission"
>;

const offered = (models: Pick<AgentModels, "modelFor" | "modelUnavailable">, model: string) =>
  models.modelUnavailable(model).length === 0;

function matches(rule: ModelPolicyRule, { model, modelName }: ModelChoice): boolean {
  const { match } = rule;
  if ("model" in match) return match.model === model;
  if ("alias" in match) return match.alias === modelName;
  return picomatch.isMatch(model, match["model-glob"], { dot: true });
}

function namedChoice(
  models: Pick<AgentModels, "modelFor" | "modelUnavailable">,
  name: string,
): ModelChoice {
  return { model: models.modelFor(name) ?? name, modelName: name };
}

export function chooseAgentModel(
  meta: ModelMetadata,
  models: Pick<AgentModels, "modelFor" | "modelUnavailable">,
  override?: string | null,
): ModelChoice | undefined {
  const written = override ?? meta.model;
  const choice = written === undefined ? undefined : namedChoice(models, written);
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
  const fallback = models.modelFor();
  return fallback === undefined ? choice : { model: fallback };
}

export function modelSettings(
  meta: ModelMetadata,
  choice: ModelChoice,
  effort?: string | null,
): ModelSettings {
  return settingsOf(meta, choice, matchingPolicy(meta, choice), effort);
}

function matchingPolicy(meta: ModelMetadata, choice: ModelChoice) {
  return meta["model-policies"]?.find((rule) => matches(rule, choice));
}

function settingsOf(
  meta: ModelMetadata,
  choice: ModelChoice,
  policy?: ModelPolicyRule,
  effort?: string | null,
): ModelSettings {
  const requested = effort ?? policy?.override?.effort ?? meta.effort;
  return {
    model: choice.model,
    ...(choice.modelName !== undefined ? { modelName: choice.modelName } : {}),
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
  meta: ModelMetadata,
  own: ModelChoice | undefined,
  models: readonly OfferedModel[],
) {
  if (!meta["model-policies"]?.length) return undefined;
  return models.flatMap((model) => {
    const choice = own?.model === model.id ? own : pickerModelChoice(model);
    const rule = matchingPolicy(meta, choice);
    return rule
      ? [
          {
            model: model.id,
            effort: settingsOf(meta, choice, rule).effort ?? null,
            when: rule.when ?? null,
          },
        ]
      : [];
  });
}

export function unmatchedPolicies(meta: ModelMetadata, models: readonly OfferedModel[]) {
  return (meta["model-policies"] ?? []).flatMap((rule, index) => {
    if (models.some((model) => matches(rule, pickerModelChoice(model)))) return [];
    const { match } = rule;
    const name =
      "model" in match ? match.model : "alias" in match ? match.alias : match["model-glob"];
    return [{ index, name }];
  });
}
