import { createHash } from "node:crypto";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type { JsonValue } from "@meridian/contracts/threads";
import type { ThreadWorkBinding } from "@meridian/contracts/works";

export function hashPromptBakeContent(input: {
  workBinding?: ThreadWorkBinding | null;
  composedSystemPrompt: string;
  composedSystemHints: string;
  bakedSkillSlugs: string[];
  bakedTools: JsonValue;
  bakedConnections: McpBakedConnection[];
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.composedSystemPrompt,
        input.composedSystemHints,
        input.bakedSkillSlugs,
        input.bakedTools,
        input.bakedConnections,
        input.workBinding ?? null,
      ]),
    )
    .digest("hex");
}
