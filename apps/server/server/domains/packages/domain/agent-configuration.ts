import {
  permissionForTools,
  projectToolPolicy,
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
    ...(meta["bash-policy"] ? { "bash-policy": meta["bash-policy"] } : {}),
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
  narrowBashPolicy(
    configuration,
    limits.flatMap((limit) => limit["bash-policy"]?.deny ?? []),
  );
  configuration.permission = permissionForTools(configuration);
}

export function narrowBashPolicy(
  configuration: ResolvedAgentConfiguration,
  patterns: string[],
): void {
  if (!projectToolPolicy(configuration, "subagent").has("bash")) {
    delete configuration["bash-policy"];
  } else if (patterns.length) {
    configuration["bash-policy"] = {
      deny: [...new Set([...(configuration["bash-policy"]?.deny ?? []), ...patterns])],
    };
  }
}
