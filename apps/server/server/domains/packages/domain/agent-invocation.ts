import type { NormalizedAgentMetadata } from "./compile-package.js";

export function canStartChat(metadata: NormalizedAgentMetadata): boolean {
  return metadata["user-invocable"] !== false;
}

export function listedForChat(metadata: NormalizedAgentMetadata): boolean {
  return metadata.mode !== "subagent" && canStartChat(metadata);
}

export function listedForSpawn(metadata: NormalizedAgentMetadata): boolean {
  return metadata.mode !== "primary";
}
