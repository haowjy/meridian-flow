import {
  permissionForTools,
  type ResolvedAgentConfiguration,
  toolsBeyond,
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
    permission: permissionForTools(meta),
  };
}

export function limitChildConfiguration(
  configuration: ResolvedAgentConfiguration,
  ...limits: ResolvedAgentConfiguration[]
): void {
  const denied = new Set(limits.flatMap((limit) => toolsBeyond(limit, configuration)));
  if (denied.size) {
    configuration["disallowed-tools"] = [...(configuration["disallowed-tools"] ?? []), ...denied];
  }
  configuration.permission = permissionForTools(configuration);
}
