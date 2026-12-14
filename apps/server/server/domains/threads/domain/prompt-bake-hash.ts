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
  staticSystemPrompt: string;
  bakedSkillSlugs: string[];
  bakedTools: JsonValue;
  bakedToolAccess?: PromptBake["bakedToolAccess"];
  bakedConnections: McpBakedConnection[];
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.staticSystemPrompt,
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

export function hashWorkspaceState(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}
