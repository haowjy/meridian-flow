import type { ToolPolicy, ToolPolicyRefusal } from "@meridian/contracts/agents";
import type { Tool } from "@meridian-flow/runtime/gateway";
import { teachToolName } from "../../tools/wrong-call.js";

export function advertiseTools<T extends Tool>(tools: T[] | undefined, policy: ToolPolicy): T[] {
  return (tools ?? []).filter((tool) => policy.has(tool.name));
}

export function toolPolicyDenial(
  tool: string,
  connectionReason: string | null | undefined,
  advertised: readonly Tool[],
): { kind: "permission_denied"; reason: string; refusal: ToolPolicyRefusal } {
  return {
    kind: "permission_denied",
    reason: teachToolName(
      connectionReason ?? `This agent has no "${tool}" tool.`,
      tool,
      advertised,
      Boolean(connectionReason),
    ),
    refusal: connectionReason ? { kind: "action_denied" } : { kind: "missing_tool", tool },
  };
}
