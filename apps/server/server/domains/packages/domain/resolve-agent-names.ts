import type { ResolvedAgentNames, RetainedSkillReference } from "@meridian/contracts/agents";
import { canonicalizeJsonObject } from "../../../shared/canonical-json.js";
import type { Combined, Layered } from "./combine-agents.js";
import { type CompiledPackage, isError, type PackageDiagnostic } from "./compile-package.js";
import { agentRevisionId, sha256 } from "./helpers.js";
import { agentPath, skillPath } from "./mars.js";
import {
  type AgentEntry,
  agentsOf,
  type PackageLevel,
  type SkillEntry,
  skillsOf,
  winners,
} from "./package-levels.js";

import { deniesSkill } from "./tool-rules.js";

const names = <T>(items: Layered<T>[]) =>
  new Map(winners(items).map((entry) => [entry.slug, entry]));

export const nameCatalog = (levels: PackageLevel[]) => ({
  agents: names(agentsOf(levels)),
  skills: names(skillsOf(levels)),
});
type NameCatalog = ReturnType<typeof nameCatalog>;

function choice<T extends { package: AgentEntry["package"] }>(
  entry: Combined<T> | undefined,
  own?: AgentEntry["package"],
): T | null | undefined {
  return (
    entry?.contenders?.find((candidate) => candidate.package.coordinate === own?.coordinate) ??
    entry?.value
  );
}

export function resolveSkillName(catalog: NameCatalog, name: string, own?: AgentEntry["package"]) {
  const entry = catalog.skills.get(name);
  const skill = choice(entry, own);
  if (skill && !skill.diagnostics.some(isError)) return { skill };
  return { clash: skill ? undefined : entry?.clash };
}

type NamedSkill = { name: string; skill: SkillEntry };
type AgentRoot = {
  package: AgentEntry["package"];
  agent: Pick<AgentEntry["agent"], "slug" | "definition">;
};
type PlannedNode = {
  root: AgentRoot;
  skills: { load: NamedSkill[]; available: NamedSkill[] };
  namedTargets: ResolvedAgentNames["namedTargets"];
};

const revisionId = ({ package: pkg, agent }: AgentRoot) =>
  agentRevisionId(pkg, agent.slug, pkg.grammarVersion);

export function resolveAgentNames(catalog: NameCatalog, root: AgentRoot) {
  const agents = new Map<string, PlannedNode>();
  const warnings: PackageDiagnostic[] = [];
  const pending = [root];
  for (const entry of pending) {
    const id = revisionId(entry);
    if (agents.has(id)) continue;
    const resolved = resolveNode(catalog, entry);
    agents.set(id, resolved.node);
    warnings.push(...resolved.warnings);
    for (const target of resolved.targets) pending.push(target);
  }
  return { agents, warnings };
}

export function resolveNode(catalog: NameCatalog, root: AgentRoot) {
  const warnings: PackageDiagnostic[] = [];
  const targets: AgentEntry[] = [];
  const node: PlannedNode = { root, skills: { load: [], available: [] }, namedTargets: [] };
  const meta = root.agent.definition?.metadata;
  const warn = (kind: string, name: string, path: (string | number)[], clash?: string) =>
    warnings.push({
      file: agentPath(root.agent.slug),
      code: "flow.name-missing",
      severity: "warning",
      path,
      message: clash
        ? `${kind} "${name}" was left out. ${clash}.`
        : `${kind} "${name}" was left out: no usable match in this project's catalog.`,
    });
  for (const key of ["load", "available"] as const) {
    for (const [index, name] of (meta?.skills?.[key] ?? []).entries()) {
      if (deniesSkill(meta, name)) continue;
      const { skill, clash } = resolveSkillName(catalog, name, root.package);
      if (skill) node.skills[key].push({ name, skill });
      else warn("Skill", name, ["skills", key, index], clash);
    }
  }
  for (const [index, name] of (meta?.subagents ?? []).entries()) {
    const entry = catalog.agents.get(name);
    const target = choice(entry, root.package);
    if (target?.agent.definition) {
      targets.push(target);
      node.namedTargets.push({ name, definitionRevisionId: revisionId(target) });
    } else {
      warn("Subagent", name, ["subagents", index], target ? undefined : entry?.clash);
    }
  }
  return { node, targets, warnings };
}

export function skillReference(
  packageRevisionId: string,
  { name, skill }: NamedSkill,
): RetainedSkillReference {
  const prefix = `skills/${skill.slug}/`;
  return {
    name,
    packageRevisionId,
    path: skillPath(skill.slug),
    contentDigest: sha256(
      JSON.stringify(
        canonicalizeJsonObject(
          Object.fromEntries(
            Object.entries(skill.package.files).filter(([path]) => path.startsWith(prefix)),
          ),
        ),
      ),
    ),
  };
}

export const nameFindings = (catalog: ReturnType<typeof nameCatalog>, pkg: CompiledPackage) =>
  pkg.agents.flatMap((agent) => resolveNode(catalog, { package: pkg, agent }).warnings);
