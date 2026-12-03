import type { NormalizedAgentMetadata } from "./compile-package.js";

export function canStartChat(metadata: NormalizedAgentMetadata): boolean {
  return metadata.mode !== "subagent" && metadata["user-invocable"] !== false;
}

export function listedForSpawn(metadata: NormalizedAgentMetadata): boolean {
  return metadata.mode !== "primary";
}
