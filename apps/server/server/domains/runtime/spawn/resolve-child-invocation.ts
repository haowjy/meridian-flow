import {
  GENERIC_SUBAGENT_SLUG,
  type InvocationOverlay,
  type InvocationPatch,
  type ResolvedAgentConfiguration,
  type RetainedSkillReference,
  toolsBeyond,
} from "@meridian/contracts/agents";
import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import {
  type AgentRevision,
  type AgentRevisionBinding,
  type AgentRevisionStore,
  resolveAgentConfiguration,
} from "../../packages/index.js";
import {
  type InvalidArgumentIssue,
  type InvalidArgumentsResult,
  invalidArgumentsResult,
} from "../tools/invalid-arguments.js";
import { applyInvocationPatch } from "./apply-invocation-patch.js";

export interface ModelFor {
  (named: string): string;
  (named?: string): string | undefined;
}

export interface ResolveChildInvocationDeps {
  agentRevisions: Pick<AgentRevisionStore, "readRevision">;
  modelFor: ModelFor;
  modelUnavailable(model: string): string[];
}

export interface ResolveChildInvocationInput {
  parentAgent: AgentRevisionBinding;
  requestedSlug: string;
  resolveSkills(names: string[]): Promise<Map<string, RetainedSkillReference | string>>;
  overrides?: InvocationPatch;
  appendSystemPrompt?: string;
}

export type ResolveChildInvocationOutcome =
  | {
      ok: true;
      revision: AgentRevision | null;
      configuration: ResolvedAgentConfiguration;
      resolvedSlug: string;
      defaultTitle: string;
      invocationOverlay: InvocationOverlay | null;
      warnings: string[];
    }
  | { ok: false; error: MeridianError }
  | { ok: false; invalidArguments: InvalidArgumentsResult };

export async function resolveChildInvocation(
  input: ResolveChildInvocationInput,
  deps: ResolveChildInvocationDeps,
): Promise<ResolveChildInvocationOutcome> {
  const { parentAgent, requestedSlug } = input;
  let revision: AgentRevision | null;
  let configuration: ResolvedAgentConfiguration;
  let resolvedSlug: string;
  let defaultTitle: string;
  let warnings: string[] = [];
  if (requestedSlug === "") {
    configuration = { ...parentAgent.configuration };
    revision = null;
    resolvedSlug = GENERIC_SUBAGENT_SLUG;
    defaultTitle = GENERIC_SUBAGENT_SLUG;
  } else {
    const target = parentAgent.configuration.namedTargets.find(
      (item) => item.name === requestedSlug,
    );
    if (!target) {
      return {
        ok: false,
        error: meridianErrorFromSystem(
          "spawn_agent_not_allowed",
          `Agent "${requestedSlug}" is not in caller subagents`,
        ),
      };
    }
    const childAgent = await deps.agentRevisions.readRevision(target.definitionRevisionId);
    if (!childAgent) {
      return {
        ok: false,
        error: meridianErrorFromSystem(
          "spawn_agent_not_found",
          `Agent "${requestedSlug}" is unavailable in the caller's retained graph`,
        ),
      };
    }
    revision = childAgent;
    const model = deps.modelFor(childAgent.definition.metadata.model);
    if (!model) {
      return {
        ok: false,
        error: meridianErrorFromSystem(
          "spawn_agent_unavailable",
          "No configured default model is available.",
        ),
      };
    }
    configuration = resolveAgentConfiguration({
      revision: childAgent,
      names: parentAgent.configuration.agents,
      model,
    });
    resolvedSlug = requestedSlug;
    defaultTitle = `${requestedSlug} subagent`;
  }

  if (input.overrides !== undefined) {
    const raise = permissionRaiseIssue({
      requested: input.overrides.permission,
      parent: parentAgent.configuration,
      child: configuration,
      childName: resolvedSlug,
    });
    if (raise) return { ok: false, invalidArguments: invalidArgumentsResult([raise]) };
    const patched = await applyInvocationPatch({
      baseline: configuration,
      patch: input.overrides,
      caller: parentAgent.configuration,
      resolveSkills: input.resolveSkills,
    });
    configuration = patched.configuration;
    warnings = patched.warnings;
    if (input.overrides.model !== undefined)
      configuration.model = deps.modelFor(configuration.model);
  }

  const denied = toolsBeyond(parentAgent.configuration, configuration);
  if (denied.length)
    configuration["disallowed-tools"] = [...(configuration["disallowed-tools"] ?? []), ...denied];
  if (parentAgent.configuration.permission === "read") configuration.permission = "read";

  const unavailable = deps.modelUnavailable(configuration.model);
  if (unavailable.length) {
    return {
      ok: false,
      error: meridianErrorFromSystem("spawn_agent_unavailable", unavailable.join(" ")),
    };
  }

  const invocationOverlay: InvocationOverlay | null =
    input.appendSystemPrompt !== undefined || input.overrides !== undefined
      ? {
          ...(input.appendSystemPrompt !== undefined
            ? { appendSystemPrompt: input.appendSystemPrompt }
            : {}),
          ...(input.overrides !== undefined ? { overrides: input.overrides } : {}),
        }
      : null;

  return {
    ok: true,
    revision,
    configuration,
    resolvedSlug,
    defaultTitle,
    invocationOverlay,
    warnings,
  };
}

function permissionRaiseIssue(input: {
  requested: ResolvedAgentConfiguration["permission"] | undefined;
  parent: ResolvedAgentConfiguration;
  child: ResolvedAgentConfiguration;
  childName: string;
}): InvalidArgumentIssue | null {
  if (input.requested !== "edit") return null;
  if (input.parent.permission === "read") {
    return {
      path: "overrides.permission",
      message: 'can only lower permission, and yours is "read"',
    };
  }
  if (input.child.permission === "read") {
    return {
      path: "overrides.permission",
      message: `can only lower permission, and ${input.childName}'s is "read"`,
    };
  }
  return null;
}
