import { createHash } from "node:crypto";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type { JsonValue, PromptBake, PromptBakeAgent } from "@meridian/contracts/threads";
import type { ThreadWorkBinding } from "@meridian/contracts/works";

export function hashPromptBakeContent(input: {
  workBinding?: ThreadWorkBinding | null;
  agent?: PromptBakeAgent | null;
  composedSystemPrompt: string;
  bakedSkillSlugs: string[];
  bakedTools: JsonValue;
  bakedToolAccess?: PromptBake["bakedToolAccess"];
  bakedConnections: McpBakedConnection[];
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.composedSystemPrompt,
        input.bakedSkillSlugs,
        input.bakedTools,
        input.bakedConnections,
        input.workBinding ?? null,
        input.agent ?? null,
        input.bakedToolAccess ?? null,
      ]),
    )
    .digest("hex");
}
