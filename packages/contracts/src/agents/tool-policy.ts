import type { AgentPermission, ResolvedAgentConfiguration } from "./execution-knobs.js";

export const DOCUMENT_EDIT_CAPABILITY = "edit_documents";
export const DOCUMENT_MUTATION_TOOLS = ["edit", "write", "move", "delete", "undo"] as const;
const documentTools = new Set<string>(DOCUMENT_MUTATION_TOOLS);

export const isDocumentEditCapability = (name: string): boolean =>
  name === DOCUMENT_EDIT_CAPABILITY || documentTools.has(name);

export const TOOL_CATALOG = [
  "read",
  ...DOCUMENT_MUTATION_TOOLS,
  "save_agents",
  "work",
  "comment",
  "ls",
  "grep",
  "bash",
  "bash_task",
  "skill",
  "ask_user",
  "spawn",
  "thread_message",
  "thread_report",
  "thread_ls",
  "thread_search",
  "thread_history",
  "return_result",
  "mcp_describe",
  "mcp_call",
  "mcp_run",
  "web_search",
  "web_fetch",
] as const;

const publishedTools = new Set<string>(TOOL_CATALOG);
export const isAgentTool = (name: string): boolean => publishedTools.has(name);

export type ToolPolicy = ReadonlySet<string>;

export type ToolPolicyRefusal = { kind: "missing_tool"; tool: string } | { kind: "action_denied" };

const SUBAGENT_REPORT = "return_result";

function expandDocumentTools(names: readonly string[]): string[] {
  return names.flatMap((name) =>
    isDocumentEditCapability(name) ? DOCUMENT_MUTATION_TOOLS : [name],
  );
}

export function projectToolPolicy(
  configuration: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
  kind: "primary" | "subagent",
  cap?: AgentPermission,
): ToolPolicy {
  const denied = new Set(expandDocumentTools(configuration["disallowed-tools"] ?? []));
  const tools = new Set(
    expandDocumentTools(configuration.tools ?? TOOL_CATALOG).filter(
      (name) => isAgentTool(name) && !denied.has(name) && name !== SUBAGENT_REPORT,
    ),
  );
  if (cap === "read") for (const tool of DOCUMENT_MUTATION_TOOLS) tools.delete(tool);
  if (!hasDocumentEditTools(tools)) tools.delete("save_agents");
  if (tools.has("bash") && !denied.has("bash_task")) tools.add("bash_task");
  if (!tools.has("bash")) tools.delete("bash_task");
  if (kind === "subagent") {
    tools.delete("ask_user");
    if (!denied.has(SUBAGENT_REPORT)) tools.add(SUBAGENT_REPORT);
  }
  return tools;
}

function hasDocumentEditTools(tools: ToolPolicy): boolean {
  return DOCUMENT_MUTATION_TOOLS.some((tool) => tools.has(tool));
}

export function permissionForTools(
  configuration: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
): AgentPermission {
  return hasDocumentEditTools(projectToolPolicy(configuration, "primary")) ? "edit" : "read";
}

export function toolsBeyond(
  before: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
  after: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
): string[] {
  const held = projectToolPolicy(before, "subagent");
  return [...projectToolPolicy(after, "subagent")].filter((tool) => !held.has(tool));
}
