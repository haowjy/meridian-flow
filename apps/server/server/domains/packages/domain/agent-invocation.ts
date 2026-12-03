import type { NormalizedAgentMetadata } from "./compile-package.js";

export function canStartChat(metadata: NormalizedAgentMetadata): boolean {
  return metadata.mode !== "subagent" && metadata["user-invocable"] !== false;
}

export function namedSpawnRestriction(metadata: NormalizedAgentMetadata): string | undefined {
  // An explicit roster entry opts in a model-invocable: false target, but cannot change its role.
  if (metadata.mode === "primary") return "Its mode is primary, so it can only start chats.";
}
