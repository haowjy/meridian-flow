import type { ResolvedAgentConfiguration } from "@meridian/contracts/agents";
import { effortLevels } from "@meridian-flow/mars-schema";
import type { NormalizedAgentMetadata } from "./compile-package.js";
import type { AgentModelEntry } from "./mars.js";

export interface OfferedModel {
  id: string;
  displayName: string;
}

export interface AgentModels {
  modelFor(named?: string): string | undefined;
  modelUnavailable(model: string): string[];
  offeredModels: readonly OfferedModel[];
}

export type ModelMetadata = Pick<NormalizedAgentMetadata, "models" | "effort">;

export interface ModelChoice {
  model: string;
  modelName?: string;
}

const efforts = new Set<string>(effortLevels());

export function invocationEffort(effort: string | undefined): string | undefined {
  return effort !== undefined && efforts.has(effort) ? effort : undefined;
}

type ModelSettings = Pick<ResolvedAgentConfiguration, "model" | "modelName" | "effort">;

type ModelLookup = Pick<AgentModels, "modelFor" | "modelUnavailable">;

function namedChoice(models: ModelLookup, name: string, exactId = false): ModelChoice {
  return { model: (exactId ? name : models.modelFor(name)) ?? name, modelName: name };
}

export function chooseAgentModel(
  meta: ModelMetadata,
  models: ModelLookup,
  override?: string | null,
  inherited?: ModelChoice,
): ModelChoice | undefined {
  const requested = override == null ? undefined : namedChoice(models, override);
  if (requested && models.modelUnavailable(requested.model).length === 0) return requested;
  let first = requested;
  for (const entry of meta.models ?? []) {
    if (entry["no-fallback"] || entry.match === "glob") continue;
    const choice = namedChoice(models, entry.model, entry.match === "id");
    if (models.modelUnavailable(choice.model).length === 0) return choice;
    first ??= choice;
  }
  if (inherited && models.modelUnavailable(inherited.model).length === 0) return inherited;
  const fallback = models.modelFor();
  return fallback === undefined ? first : { model: fallback };
}

export function modelListFallsBackToFlowDefault(meta: ModelMetadata, models: ModelLookup): boolean {
  if (!meta.models?.length) return false;
  const choice = chooseAgentModel(meta, models);
  return choice !== undefined && choice.modelName === undefined;
}

function matchesGlob(pattern: string, model: string): boolean {
  // Mars recognizes only '*' in model globs; brackets and '?' are literal.
  const [head, ...rest] = pattern.split("*");
  const tail = rest.pop();
  if (tail === undefined) return head === model;
  const end = model.length - tail.length;
  let start = head.length;
  if (start > end || !model.startsWith(head) || !model.endsWith(tail)) return false;
  for (const segment of rest) {
    const at = model.indexOf(segment, start);
    if (at < 0 || at + segment.length > end) return false;
    start = at + segment.length;
  }
  return true;
}

function matches(entry: AgentModelEntry, { model, modelName }: ModelChoice) {
  switch (entry.match) {
    case "glob":
      return matchesGlob(entry.model, model);
    case "id":
      return entry.model === model;
    default:
      return entry.model === modelName;
  }
}

function entrySettings(meta: ModelMetadata, choice: ModelChoice) {
  let matched = false;
  let effort: AgentModelEntry["effort"];
  let when: AgentModelEntry["when"];
  for (const entry of meta.models ?? []) {
    if (!matches(entry, choice)) continue;
    matched = true;
    effort ??= entry.effort;
    when ??= entry.when;
  }
  return { matched, effort, when };
}

export function modelSettings(
  meta: ModelMetadata,
  choice: ModelChoice,
  effort?: string | null,
): ModelSettings {
  const entry = entrySettings(meta, choice);
  const requested = effort ?? entry.effort ?? meta.effort;
  return {
    model: choice.model,
    ...(choice.modelName !== undefined ? { modelName: choice.modelName } : {}),
    ...(requested !== undefined && requested !== "auto" ? { effort: requested } : {}),
  };
}

export function pickerModelChoice(
  meta: ModelMetadata,
  { id, displayName }: OfferedModel,
): ModelChoice {
  const named = meta.models?.find(
    (entry) => entry.match !== "glob" && entry.match !== "id" && entry.model === displayName,
  );
  return { model: id, modelName: named ? displayName : id };
}

export function pickerModelDefaults(
  meta: ModelMetadata,
  own: ModelChoice | undefined,
  models: readonly OfferedModel[],
) {
  if (!meta.models?.length) return undefined;
  return models.flatMap((model) => {
    const choice = own?.model === model.id ? own : pickerModelChoice(meta, model);
    const entry = entrySettings(meta, choice);
    if (!entry.matched) return [];
    const effort = entry.effort ?? meta.effort;
    return [
      {
        model: model.id,
        effort: effort === "auto" ? null : (effort ?? null),
        when: entry.when,
      },
    ];
  });
}

export function unofferedEntries(meta: ModelMetadata, models: readonly OfferedModel[]) {
  return (meta.models ?? []).flatMap((entry) => {
    const offered = models.some(
      (model) =>
        matches(entry, { model: model.id, modelName: model.displayName }) ||
        (entry.match === undefined && entry.model === model.id),
    );
    return offered ? [] : [entry.model];
  });
}
