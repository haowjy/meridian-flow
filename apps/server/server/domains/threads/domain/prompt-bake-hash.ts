import { createHash } from "node:crypto";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type {
  JsonValue,
  PromptBake,
  PromptBakeAgent,
  ThreadWorkBinding,
} from "@meridian/contracts/threads";

export function hashPromptBakeContent(input: {
  workBinding?: ThreadWorkBinding | null;
  agent?: PromptBakeAgent | null;
  staticSystemPrompt: string;
  dynamicSystemPrompt?: string | null;
  bakedSkillSlugs: string[];
  bakedTools: JsonValue;
  bakedToolAccess?: PromptBake["bakedToolAccess"];
  bakedConnections: McpBakedConnection[];
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.staticSystemPrompt,
        input.dynamicSystemPrompt ?? null,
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
