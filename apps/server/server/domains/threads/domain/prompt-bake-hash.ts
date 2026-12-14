import { createHash } from "node:crypto";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type {
  JsonValue,
  PromptBake,
  PromptBakeAgent,
  PromptBakeWorkBinding,
} from "@meridian/contracts/threads";

export function hashWorkContext(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function hashPromptBakeContent(input: {
  workBinding?: PromptBakeWorkBinding | null;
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
