import {
  type InvocationPatch,
  permissionForTools,
  type ResolvedAgentConfiguration,
  type RetainedSkillReference,
} from "@meridian/contracts/agents";
import { canonicalizeJsonObject } from "../../../shared/canonical-json.js";
import type { AgentRevision, AgentRevisionStore } from "../ports/agent-revision-store.js";
import { type AgentModels, chooseAgentModel, modelSettings } from "./agent-model.js";
import { isError } from "./compile-package.js";
import { sha256 } from "./helpers.js";
import { GRAMMAR_VERSION, readSkill, skillPath, skillSlugOf } from "./mars.js";
import type { PackageLevels } from "./package-levels.js";
import type { SkillFiles } from "./types.js";

export class AgentConfigurationError extends Error {}

export function skillReference(
  packageRevisionId: string,
  files: SkillFiles,
  slug: string,
): RetainedSkillReference {
  const prefix = `skills/${slug}/`;
  return {
    packageRevisionId,
    path: skillPath(slug),
    contentDigest: sha256(
      JSON.stringify(
        canonicalizeJsonObject(
          Object.fromEntries(Object.entries(files).filter(([name]) => name.startsWith(prefix))),
        ),
      ),
    ),
  };
}

export async function retainedPackageSkillMaps(
  packageRevisionId: string,
  store: Pick<AgentRevisionStore, "readSource">,
): Promise<Map<string, Map<string, RetainedSkillReference>>> {
  const source = await store.readSource(packageRevisionId);
  if (!source) throw new AgentConfigurationError("A retained package source is missing.");
  const skills = new Map<string, RetainedSkillReference>();
  for (const path of Object.keys(source.files).sort()) {
    const slug = skillSlugOf(path);
    if (slug === undefined || readSkill(slug, source.files[path]).diagnostics.some(isError))
      continue;
    skills.set(slug, skillReference(packageRevisionId, source.files, slug));
  }
  return new Map([[packageRevisionId, skills]]);
}

export interface RetainedSkillResolver {
  resolve(reference: string): RetainedSkillReference;
}

export async function buildRetainedSkillResolver(input: {
  packageRevisionId: string;
  store: Pick<AgentRevisionStore, "readSource">;
}): Promise<RetainedSkillResolver> {
  const skills = (await retainedPackageSkillMaps(input.packageRevisionId, input.store)).get(
    input.packageRevisionId,
  );
  return {
    resolve(reference) {
      const skill = skills?.get(reference);
      if (!skill) {
        throw new AgentConfigurationError(`Skill "${reference}" is missing in the package.`);
      }
      return skill;
    },
  };
}

export async function retainedModelMetadata(
  revision: AgentRevision,
  readPackage: PackageLevels["savedPackage"],
) {
  if (revision.grammarVersion !== GRAMMAR_VERSION) {
    const pkg = await readPackage(revision.packageRevisionId);
    const agent = pkg?.agents.find(({ slug }) => slug === revision.slug);
    if (agent?.definition) return agent.definition.metadata;
  }
  return revision.definition.metadata;
}

export async function resolveAgentConfiguration(
  input: Pick<AgentModels, "modelFor" | "modelUnavailable"> & {
    revision: AgentRevision;
    store: Pick<AgentRevisionStore, "readSource" | "readPackageDefinitions">;
    overrides?: Pick<InvocationPatch, "model" | "effort">;
    metadata?: AgentRevision["definition"]["metadata"];
  },
): Promise<ResolvedAgentConfiguration> {
  const { revision, store } = input;
  const source = await store.readSource(revision.packageRevisionId);
  if (!source) throw new AgentConfigurationError("A retained package source is missing.");
  const siblings = await store.readPackageDefinitions(
    revision.packageRevisionId,
    revision.grammarVersion,
  );
  const resolveSkill = (slug: string): RetainedSkillReference => {
    if (!Object.hasOwn(source.files, skillPath(slug))) {
      throw new AgentConfigurationError(`Skill "${slug}" is missing in the package.`);
    }
    return skillReference(revision.packageRevisionId, source.files, slug);
  };
  const meta = revision.definition.metadata;
  const modelMeta = input.metadata ?? meta;
  const choice = chooseAgentModel(modelMeta, input, input.overrides?.model);
  if (!choice) throw new AgentConfigurationError("No configured default model is available.");
  return {
    ...modelSettings(modelMeta, choice, input.overrides?.effort),
    permission: permissionForTools(meta),
    skills: {
      load: (meta.skills?.load ?? []).map(resolveSkill),
      available: (meta.skills?.available ?? []).map(resolveSkill),
    },
    namedTargets: (meta.subagents ?? []).map((name) => {
      const target = siblings.find((agent) => agent.slug === name);
      if (!target) throw new AgentConfigurationError(`Agent "${name}" is missing in the package.`);
      return { name, definitionRevisionId: target.id };
    }),
    ...(meta.tools !== undefined ? { tools: meta.tools } : {}),
    ...(meta["disallowed-tools"] !== undefined
      ? { "disallowed-tools": meta["disallowed-tools"] }
      : {}),
  };
}
