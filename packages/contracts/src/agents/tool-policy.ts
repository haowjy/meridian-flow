import type { AgentPermission, ResolvedAgentConfiguration } from "./execution-knobs.js";

export const TOOL_CATALOG = [
  "read",
  "write",
  "work",
  "ls",
  "grep",
  "skill",
  "ask_user",
  "spawn",
  "thread_message",
  "thread_report",
  "thread_ls",
  "thread_history",
  "return_result",
  "mcp_describe",
  "mcp_call",
  "mcp_run",
  "web_search",
  "web_fetch",
] as const;

export const OPT_IN_TOOLS = ["save_agents"] as const;

const publishedTools = new Set<string>([...TOOL_CATALOG, ...OPT_IN_TOOLS]);
export const isAgentTool = (name: string): boolean => publishedTools.has(name);

export type ToolPolicy = ReadonlySet<string>;

export type ToolPolicyRefusal = { kind: "missing_tool"; tool: string } | { kind: "action_denied" };

const SUBAGENT_REPORT = "return_result";

export function projectToolPolicy(
  configuration: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
  kind: "primary" | "subagent",
  cap?: AgentPermission,
): ToolPolicy {
  const denied = new Set(configuration["disallowed-tools"] ?? []);
  const tools = new Set(
    (configuration.tools ?? TOOL_CATALOG).filter(
      (name) => isAgentTool(name) && !denied.has(name) && name !== SUBAGENT_REPORT,
    ),
  );
  if (cap === "read") tools.delete("write");
  if (!tools.has("write")) tools.delete("save_agents");
  if (kind === "subagent") {
    tools.delete("ask_user");
    if (!denied.has(SUBAGENT_REPORT)) tools.add(SUBAGENT_REPORT);
  }
  return tools;
}

export function permissionForTools(
  configuration: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
): AgentPermission {
  return projectToolPolicy(configuration, "primary").has("write") ? "edit" : "read";
}

export function toolsBeyond(
  before: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
  after: Pick<ResolvedAgentConfiguration, "tools" | "disallowed-tools">,
): string[] {
  const held = projectToolPolicy(before, "subagent");
  return [...projectToolPolicy(after, "subagent")].filter((tool) => !held.has(tool));
}
