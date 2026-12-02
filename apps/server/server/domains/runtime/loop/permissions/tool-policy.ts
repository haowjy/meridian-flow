import type { ToolPolicy, ToolPolicyRefusal } from "@meridian/contracts/agents";
import type { Tool } from "@meridian-flow/runtime/gateway";

export function advertiseTools<T extends Tool>(tools: T[] | undefined, policy: ToolPolicy): T[] {
  return (tools ?? []).filter((tool) => policy.has(tool.name));
}

export function toolPolicyDenial(
  tool: string,
  connectionReason: string | null | undefined,
): { kind: "permission_denied"; reason: string; refusal: ToolPolicyRefusal } {
  return connectionReason
    ? { kind: "permission_denied", reason: connectionReason, refusal: { kind: "action_denied" } }
    : {
        kind: "permission_denied",
        reason: `This agent has no "${tool}" tool.`,
        refusal: { kind: "missing_tool", tool },
      };
}
