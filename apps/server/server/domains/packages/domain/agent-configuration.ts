import {
  DEFAULT_AGENT_PERMISSION,
  type ResolvedAgentConfiguration,
} from "@meridian/contracts/agents";
import type { AgentRevision } from "../ports/agent-revision-store.js";

export function resolveAgentConfiguration(input: {
  revision: AgentRevision;
  names: ResolvedAgentConfiguration["agents"];
  model: string;
}): ResolvedAgentConfiguration {
  const { revision, names, model } = input;
  const meta = revision.definition.metadata;
  const { skills, namedTargets } = names[revision.id];
  return {
    skills,
    namedTargets,
    agents: names,
    model,
    ...(meta.tools !== undefined ? { tools: meta.tools } : {}),
    ...(meta["disallowed-tools"] !== undefined
      ? { "disallowed-tools": meta["disallowed-tools"] }
      : {}),
    ...(meta.effort !== undefined ? { effort: meta.effort } : {}),
    permission: meta.permission ?? DEFAULT_AGENT_PERMISSION,
  };
}
