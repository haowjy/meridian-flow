import type {
  ResolvedAgentConfiguration,
  ResolvedAgentNames,
  RetainedSkillReference,
} from "@meridian/contracts/agents";
import { canonicalizeJsonObject } from "../../../shared/canonical-json.js";
import type {
  AgentRevision,
  AgentRevisionBinding,
  AgentRevisionStore,
} from "../ports/agent-revision-store.js";
import type { CompiledAgentDefinition, CompiledPackage } from "./compile-package.js";
import { type resolveAgentNames, skillReference } from "./resolve-agent-names.js";

type Plan = ReturnType<typeof resolveAgentNames>["agents"];

export async function bindAgentNames(
  root: string,
  agents: Plan,
  install: (pkg: CompiledPackage) => Promise<{ packageRevisionId: string }>,
  previous?: AgentRevisionBinding,
): Promise<ResolvedAgentConfiguration["agents"]> {
  const packages = new Map<CompiledPackage, ReturnType<typeof install>>();
  const installed = (pkg: CompiledPackage) => {
    const pending = packages.get(pkg) ?? install(pkg);
    packages.set(pkg, pending);
    return pending;
  };
  const refs = new Map<CompiledPackage, Map<string, RetainedSkillReference>>();
  const resolved = Object.fromEntries(
    await Promise.all(
      [...agents].map(async ([id, node]) => {
        await installed(node.root.package);
        const skills = async (key: "load" | "available") =>
          Promise.all(
            node.skills[key].map(async (entry) => {
              const pkg = entry.skill.package;
              const { packageRevisionId } = await installed(pkg);
              const byName = refs.get(pkg) ?? new Map<string, RetainedSkillReference>();
              refs.set(pkg, byName);
              const ref = byName.get(entry.name) ?? skillReference(packageRevisionId, entry);
              byName.set(entry.name, ref);
              return ref;
            }),
          );
        return [
          id,
          {
            namedTargets: node.namedTargets,
            skills: { load: await skills("load"), available: await skills("available") },
          },
        ] as const;
      }),
    ),
  );
  return previous?.revision
    ? mergeNames(root, resolved, agents, previous.configuration, previous.revision.id)
    : resolved;
}

function mergeNames(
  root: string,
  fresh: Record<string, ResolvedAgentNames>,
  plan: Plan,
  previous: ResolvedAgentConfiguration,
  oldRoot: string,
): Record<string, ResolvedAgentNames> {
  const merged: Record<string, ResolvedAgentNames> = {};
  const retained = new Map<string, ResolvedAgentNames>();
  function keep(id: string) {
    if (retained.has(id)) return;
    const node = previous.agents[id];
    retained.set(id, node);
    for (const edge of node.namedTargets) keep(edge.definitionRevisionId);
  }
  function visit(id: string, oldId?: string) {
    if (merged[id]) return;
    const node = fresh[id];
    const old = oldId === oldRoot ? previous : oldId ? previous.agents[oldId] : undefined;
    const meta = plan.get(id)?.root.agent.definition?.metadata;
    const choose = <T extends { name: string }>(
      declarations: string[] | undefined,
      fresh: T[],
      old: T[] = [],
    ) => {
      const byName = new Map([...old, ...fresh].map((x) => [x.name, x]));
      return (declarations ?? []).flatMap((name) => {
        const match = byName.get(name);
        return match ? [match] : [];
      });
    };
    const namedTargets = choose(meta?.subagents, node.namedTargets, old?.namedTargets);
    merged[id] = {
      skills: {
        load: choose(meta?.skills?.load, node.skills.load, old?.skills.load),
        available: choose(meta?.skills?.available, node.skills.available, old?.skills.available),
      },
      namedTargets,
    };
    const current = new Set(node.namedTargets);
    const incumbents = new Map(old?.namedTargets.map((x) => [x.name, x.definitionRevisionId]));
    for (const edge of namedTargets) {
      if (current.has(edge)) visit(edge.definitionRevisionId, incumbents.get(edge.name));
      else keep(edge.definitionRevisionId);
    }
  }
  visit(root, oldRoot);
  for (const [id, node] of retained) merged[id] ??= node;
  return merged;
}

export async function runsDifferently(
  store: Pick<AgentRevisionStore, "readRevision">,
  before: AgentRevisionBinding,
  after: { revision: AgentRevision; configuration: ResolvedAgentConfiguration },
): Promise<boolean> {
  if (!before.revision) return true;
  const seen = new Set<string>();
  const signature = (value: Record<string, unknown>) =>
    JSON.stringify(canonicalizeJsonObject(value));
  const shape = (names: ResolvedAgentNames) => {
    const skills = (list: RetainedSkillReference[]) =>
      list.map(({ name, contentDigest }) => [name, contentDigest]);
    return {
      load: skills(names.skills.load),
      available: skills(names.skills.available),
      targets: names.namedTargets.map(({ name }) => name),
    };
  };
  const behaviour = ({
    systemPrompt,
    metadata: { skills, subagents, ...knobs },
  }: CompiledAgentDefinition) => signature({ systemPrompt, knobs });
  async function differs(old: ResolvedAgentNames, next: ResolvedAgentNames): Promise<boolean> {
    if (signature(shape(old)) !== signature(shape(next))) return true;
    for (const [i, edge] of old.namedTargets.entries()) {
      const a = edge.definitionRevisionId;
      const b = next.namedTargets[i].definitionRevisionId;
      const pair = `${a}:${b}`;
      if (seen.has(pair)) continue;
      seen.add(pair);
      if (a !== b) {
        const [left, right] = await Promise.all([store.readRevision(a), store.readRevision(b)]);
        if (!left || !right) throw new Error("Retained Agent graph references a missing revision");
        if (behaviour(left.definition) !== behaviour(right.definition)) return true;
      }
      if (await differs(before.configuration.agents[a], after.configuration.agents[b])) return true;
    }
    return false;
  }
  const knobs = ({
    agents,
    skills,
    namedTargets,
    catalogSlug,
    ...rest
  }: ResolvedAgentConfiguration) => signature(rest);
  return (
    behaviour(before.revision.definition) !== behaviour(after.revision.definition) ||
    knobs(before.configuration) !== knobs(after.configuration) ||
    (await differs(before.configuration, after.configuration))
  );
}
