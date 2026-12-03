import type { NormalizedAgentMetadata } from "./compile-package.js";

export function canInvokeInChat(metadata: NormalizedAgentMetadata): boolean {
  return metadata["user-invocable"] !== false;
}

export function canStartChat(metadata: NormalizedAgentMetadata): boolean {
  return metadata.mode !== "subagent" && canInvokeInChat(metadata);
}

export function listedForSpawn(metadata: NormalizedAgentMetadata): boolean {
  return metadata.mode !== "primary";
}
