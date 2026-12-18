import type { Tool } from "@meridian-flow/runtime/gateway";
import { type ActivatedSkillBody, formatInvokedSkills } from "./activated-skills.js";
import { DOCUMENT_DIALECT_CORE_INSTRUCTION } from "./system-instructions/document-dialect.js";
import { RUNTIME_URI_SYSTEM_INSTRUCTION } from "./system-instructions/runtime-uris.js";
import { STANDING_INSTRUCTIONS_SYSTEM_INSTRUCTION } from "./system-instructions/standing-instructions.js";

export type PromptInventoryListing = { slug: string; name: string; description: string };

export type NamedSubagentListing = PromptInventoryListing & { modelOptions?: string[] };

export interface AssembleComposedSystemPromptInput {
  basePrompt?: string | null;
  appendPrompt?: string | null;
  availableSkills?: readonly PromptInventoryListing[];
  preloadedSkills?: readonly ActivatedSkillBody[];
  namedSubagents?: readonly NamedSubagentListing[];
  deferredTools?: readonly Tool[];
  subagentGuidance?: string | null;
  permissionGuidance?: string | null;
}

// Every section here is frozen into the thread's prompt bake for KV-cache reuse.
// Only add static or session-lifetime data (and certify any new field in
// CERTIFIED_STATIC_SYSTEM_PROMPT_FIELDS in context-builder.test.ts). Anything dynamic
// (live state, timestamps, per-turn changes) belongs in appended <system_update> turns,
// tool results, or invoked skills.
export function assembleComposedSystemPrompt(input: AssembleComposedSystemPromptInput): string {
  return [
    input.basePrompt,
    input.appendPrompt,
    input.permissionGuidance,
    input.subagentGuidance,
    RUNTIME_URI_SYSTEM_INSTRUCTION,
    STANDING_INSTRUCTIONS_SYSTEM_INSTRUCTION,
    DOCUMENT_DIALECT_CORE_INSTRUCTION,
    input.preloadedSkills?.length ? formatInvokedSkills(input.preloadedSkills) : undefined,
    inventorySection("# Skills", input.availableSkills, "Invoke one with the `skill` tool."),
    inventorySection("# Subagents", input.namedSubagents),
    deferredToolsSection(input.deferredTools),
  ]
    .filter((section): section is string => Boolean(section && section.trim().length > 0))
    .join("\n\n");
}

function deferredToolsSection(tools?: readonly Tool[]): string | undefined {
  if (!tools?.length) return undefined;
  return [
    "# More tools",
    "",
    "Call one directly, or through `mcp_call`; `mcp_describe` gives its input schema.",
    "",
    ...tools.map((tool) => `- ${tool.name}: ${tool.description.split("\n", 1)[0].trim()}`),
  ].join("\n");
}

function inventorySection(
  heading: string,
  items: readonly NamedSubagentListing[] | undefined,
  lead?: string,
): string | undefined {
  if (!items?.length) return undefined;
  const header = lead ? `${heading}\n\n${lead}` : heading;
  const bullets = items.map((item) => {
    const identity =
      item.name && item.name !== item.slug ? `${item.slug} (${item.name})` : item.slug;
    const description = item.description.replace(/\s+/g, " ").trim();
    const head = description ? `- ${identity}: ${description}` : `- ${identity}`;
    const models = (item.modelOptions ?? []).map((option) => `  ${option}`);
    return [head, ...models].join("\n");
  });
  return `${header}\n\n${bullets.join("\n")}`;
}

export function isThreadPromptFrozen(thread: { initialPromptBakeId?: string | null }): boolean {
  return thread.initialPromptBakeId != null;
}
