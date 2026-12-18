import {
  GENERIC_AGENT_BODY,
  GENERIC_SUBAGENT_SLUG,
  projectToolPolicy,
  type ResolvedAgentConfiguration,
  type ToolPolicy,
} from "@meridian/contracts/agents";
import type { McpConnectionGrant } from "@meridian/contracts/mcp";
import type { PromptBakeAgent, Thread } from "@meridian/contracts/threads";
import type { GenerateRequest, Tool } from "@meridian-flow/runtime/gateway";
import {
  type AgentRevisionBinding,
  type AgentRevisionStore,
  type BoundAgentCatalog,
  boundAgentIdentity,
} from "../../packages/index.js";
import type { ThreadRepository } from "../../threads/index.js";
import { readChainPermission } from "../loop/permissions/agent-chain.js";
import { advertiseTools } from "../loop/permissions/tool-policy.js";
import { bindingNamesSkills } from "../loop/prompt/available-skills.js";
import { deferredToolDefinition } from "./tool-registry.js";
import type { ToolRegistry } from "./types.js";

export interface AgentThreadTurnContext {
  agentSlug: string | null;
  agent: PromptBakeAgent | null;
  gatewayParams: Pick<GenerateRequest, "model" | "reasoning">;
  tools: Tool[];
  deferredTools: Tool[];
  toolPolicy: ToolPolicy;
  agentBody: string;
  appendPrompt: string | undefined;
  subagentGuidance: string | undefined;
  permissionGuidance: string | undefined;
  connectionGrant: McpConnectionGrant;
}

export interface ResolveAgentThreadTurnContextInput {
  thread: Thread;
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding">;
  agentCatalog: Pick<BoundAgentCatalog, "followRemovedModel">;
  threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  toolRegistry: ToolRegistry;
  baseTools: Tool[] | undefined;
}

export const SUBAGENT_GUIDANCE =
  "You are a subagent. Finish by calling return_result with a report for your parent.";

const READ_PERMISSION_GUIDANCE =
  "Your permission is read: you can read files but cannot edit them.";

export function agentGatewayMetaToGenerateParams(
  meta: Pick<ResolvedAgentConfiguration, "model" | "effort">,
): Pick<GenerateRequest, "model" | "reasoning"> {
  const params: Pick<GenerateRequest, "model" | "reasoning"> = {};
  if (meta.model) params.model = meta.model;
  if (meta.effort) params.reasoning = meta.effort;
  return params;
}

export async function followedThreadBinding(
  input: Pick<ResolveAgentThreadTurnContextInput, "thread" | "agentRevisions" | "agentCatalog">,
): Promise<AgentRevisionBinding> {
  const stored = await input.agentRevisions.readThreadBinding(input.thread.id);
  if (!stored) throw new Error("Conversation has no retained Agent binding");
  return input.agentCatalog.followRemovedModel(
    input.thread.userId,
    input.thread.projectId,
    input.thread,
    stored,
  );
}

export async function resolveAgentThreadTurnContext(
  input: ResolveAgentThreadTurnContextInput,
): Promise<AgentThreadTurnContext> {
  const binding = await followedThreadBinding(input);
  const permission = (await chainIsReadOnly(input, binding.configuration.permission))
    ? "read"
    : "edit";
  const held = withoutSkillToolWhenNoSkills(
    projectToolPolicy(binding.configuration, input.thread.kind, permission),
    binding,
  );
  const returnResult = input.toolRegistry.getRegistration("return_result");
  const report = returnResult?.definition;
  const connectionGrant = { call: held.has("mcp_call"), describe: held.has("mcp_describe") };
  const deferredTools = [...held].flatMap((name) => {
    const tool =
      name === report?.name ? undefined : deferredToolDefinition(input.toolRegistry, name);
    return tool ? [tool] : [];
  });
  const policy = deferredTools.length ? new Set([...held, "mcp_call", "mcp_describe"]) : held;
  const resolvedBaseTools = input.baseTools
    ? (
        await Promise.all(
          input.baseTools.map(async (tool) => {
            const reg = input.toolRegistry.getRegistration(tool.name);
            return reg?.definitionForUser ? await reg.definitionForUser(input.thread.userId) : tool;
          }),
        )
      ).filter((tool): tool is Tool => tool !== null)
    : [];
  const tools = advertiseTools([...resolvedBaseTools, ...(report ? [report] : [])], policy);
  const agentBody = binding.revision?.definition.systemPrompt ?? GENERIC_AGENT_BODY;
  return {
    agentSlug:
      binding.revision?.slug ?? (input.thread.kind === "subagent" ? GENERIC_SUBAGENT_SLUG : null),
    agent: boundAgentIdentity(binding),
    gatewayParams: agentGatewayMetaToGenerateParams({
      model: binding.configuration.model,
      effort: binding.configuration.effort,
    }),
    tools,
    deferredTools,
    toolPolicy: held,
    connectionGrant,
    agentBody,
    appendPrompt: binding.invocationOverlay?.appendSystemPrompt,
    subagentGuidance: policy.has("return_result") ? SUBAGENT_GUIDANCE : undefined,
    permissionGuidance: permission === "read" ? READ_PERMISSION_GUIDANCE : undefined,
  };
}

function withoutSkillToolWhenNoSkills(
  policy: ToolPolicy,
  binding: Parameters<typeof bindingNamesSkills>[0],
): ToolPolicy {
  if (!policy.has("skill") || bindingNamesSkills(binding)) return policy;
  return new Set([...policy].filter((tool) => tool !== "skill"));
}

async function chainIsReadOnly(
  input: ResolveAgentThreadTurnContextInput,
  own: ResolvedAgentConfiguration["permission"],
): Promise<boolean> {
  if (own === "read") return true;
  const parentId = input.thread.parentThreadId;
  return parentId != null && (await readChainPermission(input, parentId)) === "read";
}
