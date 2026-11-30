import type { ToolPolicy } from "@meridian/contracts/agents";
import type { Tool } from "@meridian-flow/runtime/gateway";
import type { ToolRegistry } from "../tools/types.js";

export interface ModelHints {
  toolRegistry: Pick<ToolRegistry, "getRegistration">;
  threadKind: string;
  policy: ToolPolicy;
}

const withHints = (facts: string, hints: string) => `${facts}\n\nHints:\n${hints}`;

export function hintedTools(tools: readonly Tool[], hints: ModelHints | null): Tool[] {
  if (!hints) return [...tools];
  return tools.map((tool) => {
    const text = hints.toolRegistry.getRegistration(tool.name)?.hints;
    return text ? { ...tool, description: withHints(tool.description ?? "", text) } : tool;
  });
}

const URI_HINTS =
  "When you tell the writer where something is, use the sidebar's names, not the URI schemes.";
const WRITE_MODE_HINTS =
  "In draft mode, tell the writer when a change is waiting for their review. If this Work is archived, ask the writer to unarchive it when you need to change its files.";
const SUBAGENT_HINTS =
  "Make reasonable calls where the task leaves choices open, and say in your report what you assumed. If you can't do the task, stop and report what is missing.";
const SKILL_HINTS = "Load a skill before doing work it covers.";
const CONNECTION_HINTS =
  "Call mcp_describe on a connection tool before its first call. Use a connection listed as not working only when asked.";

export function hintedSystemPrompt(prompt: string, hints: ModelHints | null): string {
  if (!hints) return prompt;
  const lines = [
    URI_HINTS,
    WRITE_MODE_HINTS,
    ...(hints.threadKind === "subagent" ? [SUBAGENT_HINTS] : []),
    ...(hints.policy.has("skill") ? [SKILL_HINTS] : []),
    ...(hints.policy.has("mcp_call") ? [CONNECTION_HINTS] : []),
  ];
  return withHints(prompt, lines.join("\n"));
}
