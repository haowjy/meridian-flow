import { createHash } from "node:crypto";
import type { McpBakedConnection } from "@meridian/contracts/mcp";
import type {
  JsonValue,
  PromptBake,
  PromptBakeAgent,
  ThreadWorkBinding,
} from "@meridian/contracts/threads";

export const DYNAMIC_SYSTEM_BOUNDARY = "\n\n<!-- meridian:dynamic-system -->\n\n";

export function splitBakeSystemPrompt(composed: string): {
  staticSystemPrompt: string;
  dynamicSystemPrompt: string | null;
} {
  const index = composed.indexOf(DYNAMIC_SYSTEM_BOUNDARY);
  if (index === -1) return { staticSystemPrompt: composed, dynamicSystemPrompt: null };
  return {
    staticSystemPrompt: composed.slice(0, index),
    dynamicSystemPrompt: composed.slice(index + DYNAMIC_SYSTEM_BOUNDARY.length),
  };
}

export function joinBakeSystemPrompt(
  staticSystemPrompt: string,
  dynamicSystemPrompt: string | null,
): string {
  return dynamicSystemPrompt === null
    ? staticSystemPrompt
    : `${staticSystemPrompt}${DYNAMIC_SYSTEM_BOUNDARY}${dynamicSystemPrompt}`;
}

export function hashPromptBakeBlob(input: {
  staticSystemPrompt: string;
  agent?: PromptBakeAgent | null;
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
        input.agent ?? null,
        input.bakedToolAccess ?? null,
      ]),
    )
    .digest("hex");
}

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
