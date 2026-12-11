import { createHash } from "node:crypto";
import type { CommandId, ModelEditKey } from "@meridian/contracts";

// Arbitrary fixed namespaces: changing one orphans every stored command it named
const COMMAND_NAMESPACE = "6f1c2f3e-5a0b-4c55-9d0e-3b7a1f6a2c11";
const BLOCK_NAMESPACE = "0b8e4a77-2d1c-4f19-8a63-c5d94e7b30a2";
const FLOW_MCP_RESPONSE_NAMESPACE = "4d2f8a91-6c3e-4b7d-9e15-a0c8f2d61b47";

/** The response every MCP edit in a turn is recorded under. */
export function flowMcpResponseId(turnId: string): string {
  return uuidV5(FLOW_MCP_RESPONSE_NAMESPACE, turnId);
}

export function modelEditIds(key: Pick<ModelEditKey, "responseId" | "toolCallId">): {
  commandId: CommandId;
  blockId: string;
  digest: string;
} {
  const name = `${key.responseId}:${key.toolCallId}`;
  return {
    commandId: uuidV5(COMMAND_NAMESPACE, name) as CommandId,
    blockId: uuidV5(BLOCK_NAMESPACE, name),
    digest: createHash("sha256").update(`model_edit\0${name}`).digest("hex"),
  };
}

export function uuidV5(namespace: string, name: string): string {
  const hash = createHash("sha1")
    .update(Buffer.from(namespace.replaceAll("-", ""), "hex"))
    .update(name)
    .digest();
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
