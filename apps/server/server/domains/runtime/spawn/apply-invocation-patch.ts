import {
  type InvocationPatch,
  isAgentTool,
  type ResolvedAgentConfiguration,
  type RetainedSkillReference,
} from "@meridian/contracts/agents";
import { effortLevels } from "@meridian-flow/mars-schema";
import {
  AgentConfigurationError,
  type AgentRevisionStore,
  buildRetainedSkillResolver,
  type RetainedSkillResolver,
} from "../../packages/index.js";

export class InvocationPatchError extends Error {}

export interface ApplyInvocationPatchInput {
  baseline: ResolvedAgentConfiguration;
  patch: InvocationPatch;
  caller: ResolvedAgentConfiguration;
  store: Pick<AgentRevisionStore, "readSource">;
  packageRevisionId: string | null;
}

type PatchMerge<K extends keyof InvocationPatch> = (
  value: NonNullable<InvocationPatch[K]>,
  input: ApplyInvocationPatchInput,
) => Partial<ResolvedAgentConfiguration> | Promise<Partial<ResolvedAgentConfiguration>>;

const efforts = new Set<string>(effortLevels());

const PATCH_MERGES: { [K in keyof InvocationPatch]-?: PatchMerge<K> } = {
  model: (value) => ({ model: value }),
  effort: (value) => (efforts.has(value) ? { effort: value } : {}),
  permission: (value) => ({ permission: value }),
  "disallowed-tools": (value, input) => {
    const known = value.filter(isAgentTool);
    return known.length
      ? {
          "disallowed-tools": [
            ...new Set([...(input.baseline["disallowed-tools"] ?? []), ...known]),
          ],
        }
      : {};
  },
  subagents: (_value, input) => ({
    namedTargets: patchSubagents(input.baseline, input.patch, input.caller),
  }),
  skills: async (_value, input) => ({ skills: await patchSkills(input) }),
};

export async function applyInvocationPatch(
  input: ApplyInvocationPatchInput,
): Promise<ResolvedAgentConfiguration> {
  const { baseline } = input;

  const result: ResolvedAgentConfiguration = {
    model: baseline.model,
    skills: copySkills(baseline.skills),
    namedTargets: copyNamedTargets(baseline.namedTargets),
    permission: baseline.permission,
  };
  if (baseline.tools !== undefined) result.tools = [...baseline.tools];
  if (baseline["disallowed-tools"] !== undefined) {
    result["disallowed-tools"] = [...baseline["disallowed-tools"]];
  }
  if (baseline.effort !== undefined) result.effort = baseline.effort;

  for (const key of Object.keys(input.patch) as Array<keyof InvocationPatch>) {
    if (input.patch[key] === undefined) continue;
    const merge = PATCH_MERGES[key] as PatchMerge<keyof InvocationPatch>;
    Object.assign(result, await merge(input.patch[key] as never, input));
  }

  return result;
}

function patchSubagents(
  baseline: ResolvedAgentConfiguration,
  patch: InvocationPatch,
  caller: ResolvedAgentConfiguration,
): ResolvedAgentConfiguration["namedTargets"] {
  if (patch.subagents === undefined) return copyNamedTargets(baseline.namedTargets);
  const byName = new Map(caller.namedTargets.map((target) => [target.name, target]));
  return patch.subagents.map((name) => {
    const target = byName.get(name);
    if (!target) {
      throw new InvocationPatchError(`Subagent "${name}" is not in the caller's roster.`);
    }
    return { name, definitionRevisionId: target.definitionRevisionId };
  });
}

async function patchSkills(
  input: ApplyInvocationPatchInput,
): Promise<ResolvedAgentConfiguration["skills"]> {
  const { baseline, patch, store, packageRevisionId } = input;
  const skills = patch.skills;
  if (skills === undefined) return copySkills(baseline.skills);

  const loadNames = skills.load;
  const availableNames = skills.available;
  const needsResolver =
    (loadNames !== undefined && loadNames.length > 0) ||
    (availableNames !== undefined && availableNames.length > 0);
  if (needsResolver && !packageRevisionId) {
    throw new InvocationPatchError(
      "Cannot resolve patched skills without a retained package root.",
    );
  }
  const resolver: RetainedSkillResolver | null =
    needsResolver && packageRevisionId
      ? await buildRetainedSkillResolver({ packageRevisionId, store })
      : null;

  const resolve = (reference: string): RetainedSkillReference => {
    if (!resolver) throw new InvocationPatchError(`Cannot resolve skill "${reference}".`);
    try {
      return resolver.resolve(reference);
    } catch (error) {
      if (error instanceof AgentConfigurationError) {
        throw new InvocationPatchError(error.message);
      }
      throw error;
    }
  };

  return {
    load:
      loadNames === undefined ? copySkillReferences(baseline.skills.load) : loadNames.map(resolve),
    available:
      availableNames === undefined
        ? copySkillReferences(baseline.skills.available)
        : availableNames.map(resolve),
  };
}

function copyNamedTargets(
  targets: ResolvedAgentConfiguration["namedTargets"],
): ResolvedAgentConfiguration["namedTargets"] {
  return targets.map((target) => ({ ...target }));
}

function copySkills(
  skills: ResolvedAgentConfiguration["skills"],
): ResolvedAgentConfiguration["skills"] {
  return {
    load: copySkillReferences(skills.load),
    available: copySkillReferences(skills.available),
  };
}

function copySkillReferences(references: RetainedSkillReference[]): RetainedSkillReference[] {
  return references.map((reference) => ({ ...reference }));
}
