import type { Tool } from "@meridian-flow/runtime/gateway";
import { type ActivatedSkillBody, formatInvokedSkills } from "./activated-skills.js";
import { DOCUMENT_DIALECT_CORE_INSTRUCTION } from "./system-instructions/document-dialect.js";
import { RUNTIME_URI_SYSTEM_INSTRUCTION } from "./system-instructions/runtime-uris.js";

export type PromptInventoryListing = { slug: string; name: string; description: string };

export type NamedSubagentListing = PromptInventoryListing & { modelOptions?: string[] };

export const WORKSPACE_SYSTEM_INSTRUCTION = [
  "# Workspace",
  "",
  "- **Auto-apply**: edits land straight in the live documents.",
  "- **Draft mode**: edits (including `~/spaces/me/` and editable attached Spaces) wait in this chat's draft until the user applies or discards them. `~/.mars/`, `~/.meridian/`, and the scratch pad (`.meridian/scratch/`) always stay live. Only chats on the same draft see its pending changes (with no current Work, forks and subagents share the draft and a handoff starts a new one).",
  "- **Archived Work**: its drafts and scratch pad are frozen. Account files (`~/.mars/`, `~/.meridian/`) stay live; in auto-apply, writes outside the Work's scratch pad land live. Use `work unarchive` to edit an archived Work's drafts or scratch pad.",
].join("\n");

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

export function assembleComposedSystemPrompt(input: AssembleComposedSystemPromptInput): string {
  return [
    input.basePrompt,
    input.appendPrompt,
    input.permissionGuidance,
    input.subagentGuidance,
    WORKSPACE_SYSTEM_INSTRUCTION,
    RUNTIME_URI_SYSTEM_INSTRUCTION,
    DOCUMENT_DIALECT_CORE_INSTRUCTION,
    inventorySection("# Skills", input.availableSkills, "Load one with the `skill` tool."),
    input.preloadedSkills?.length ? formatInvokedSkills(input.preloadedSkills) : undefined,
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
