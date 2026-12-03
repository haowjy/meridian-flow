import {
  GENERIC_SUBAGENT_SLUG,
  type InvocationOverlay,
  type InvocationPatch,
  permissionForTools,
  type ResolvedAgentConfiguration,
  type RetainedSkillReference,
} from "@meridian/contracts/agents";
import { type MeridianError, meridianErrorFromSystem } from "@meridian/contracts/errors";
import {
  type AgentModels,
  type AgentRevision,
  type AgentRevisionBinding,
  type AgentRevisionStore,
  namedSpawnRestriction,
  resolveInvocationConfiguration,
} from "../../packages/index.js";
import {
  type InvalidArgumentIssue,
  type InvalidArgumentsResult,
  invalidArgumentsResult,
} from "../tools/invalid-arguments.js";

export interface ResolveChildInvocationDeps
  extends Pick<AgentModels, "modelFor" | "modelUnavailable"> {
  agentRevisions: Pick<AgentRevisionStore, "readRevision">;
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
  let resolvedSlug: string;
  let defaultTitle: string;
  if (requestedSlug === "") {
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
    const restriction = namedSpawnRestriction(childAgent.definition.metadata);
    if (restriction) {
      return {
        ok: false,
        error: meridianErrorFromSystem(
          "spawn_agent_not_allowed",
          `Cannot spawn Agent "${requestedSlug}". ${restriction}`,
        ),
      };
    }
    revision = childAgent;
    resolvedSlug = requestedSlug;
    defaultTitle = `${requestedSlug} subagent`;
  }

  const caller = parentAgent.configuration;
  const raise = permissionRaiseIssue({
    requested: input.overrides?.permission,
    parent: permissionForTools(caller),
    child: permissionForTools(revision?.definition.metadata ?? caller),
    childName: resolvedSlug,
  });
  if (raise) return { ok: false, invalidArguments: invalidArgumentsResult([raise]) };

  const resolved = await resolveInvocationConfiguration({
    revision,
    names: caller.agents,
    caller,
    patch: input.overrides,
    models: deps,
    resolveSkills: input.resolveSkills,
  });
  if (!resolved) {
    return {
      ok: false,
      error: meridianErrorFromSystem(
        "spawn_agent_unavailable",
        "No configured default model is available.",
      ),
    };
  }
  const { configuration, warnings } = resolved;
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
  parent: ResolvedAgentConfiguration["permission"];
  child: ResolvedAgentConfiguration["permission"];
  childName: string;
}): InvalidArgumentIssue | null {
  if (input.requested !== "edit") return null;
  if (input.parent === "read") {
    return {
      path: "overrides.permission",
      message: 'can only lower permission, and yours is "read"',
    };
  }
  if (input.child === "read") {
    return {
      path: "overrides.permission",
      message: `can only lower permission, and ${input.childName}'s is "read"`,
    };
  }
  return null;
}
