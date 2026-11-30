import { type ActivatedSkillBody, formatInvokedSkills } from "./activated-skills.js";
import { DOCUMENT_DIALECT_CORE_INSTRUCTION } from "./system-instructions/document-dialect.js";
import { RUNTIME_URI_SYSTEM_INSTRUCTION } from "./system-instructions/runtime-uris.js";

export type PromptInventoryListing = { slug: string; name: string; description: string };

export interface AssembleComposedSystemPromptInput {
  basePrompt?: string | null;
  appendPrompt?: string | null;
  workContext?: string;
  availableSkills?: readonly PromptInventoryListing[];
  preloadedSkills?: readonly ActivatedSkillBody[];
  namedSubagents?: readonly PromptInventoryListing[];
  connectionCatalogue?: string | null;
  subagentGuidance?: string | null;
  permissionGuidance?: string | null;
}

const WORK_HINTS =
  "In draft mode, tell the writer when a change is waiting for their review. If this Work is archived, ask the writer to unarchive it when you need to change its files.";
const SKILL_HINTS = "Load a skill before doing work it covers.";
const CONNECTION_HINTS =
  "Call mcp_describe on a connection tool before its first call. Use a connection listed as not working only when asked.";
const WRITER_NAMES_HINT =
  "When you talk to the writer, refer to things by their names rather than by block hashes, `~id`s, Work handles, thread ids or URIs.";
const SUBAGENT_HINTS =
  "Make reasonable calls where the task leaves choices open, and say in your report what you assumed. If you can't do the task, stop and report what is missing.";

export interface ComposedSystemPrompt {
  facts: string;
  hints: string;
}

export function assembleComposedSystemPrompt(
  input: AssembleComposedSystemPromptInput,
): ComposedSystemPrompt {
  const sections: [facts: string | null | undefined, hints?: string][] = [
    [input.basePrompt],
    [input.appendPrompt],
    [input.workContext, WORK_HINTS],
    [input.permissionGuidance],
    [
      inventorySection("Available skills\nLoad a skill with skill.", input.availableSkills),
      SKILL_HINTS,
    ],
    [input.preloadedSkills?.length ? formatInvokedSkills(input.preloadedSkills) : undefined],
    [inventorySection("Named subagents", input.namedSubagents)],
    [input.connectionCatalogue, CONNECTION_HINTS],
    [DOCUMENT_DIALECT_CORE_INSTRUCTION],
    [RUNTIME_URI_SYSTEM_INSTRUCTION, WRITER_NAMES_HINT],
    [input.subagentGuidance, SUBAGENT_HINTS],
  ];
  const present = sections.filter(([facts]) => facts);
  return {
    facts: present.map(([facts]) => facts).join("\n\n"),
    hints: present.flatMap(([, hints]) => (hints ? [hints] : [])).join("\n"),
  };
}

function inventorySection(
  heading: string,
  items: readonly PromptInventoryListing[] | undefined,
): string | undefined {
  if (!items?.length) return undefined;
  return [
    heading,
    ...items.map((item) => {
      const identity =
        item.name && item.name !== item.slug ? `${item.slug} (${item.name})` : item.slug;
      const description = item.description.replace(/\s+/g, " ").trim();
      return description ? `${identity}\n${description}` : identity;
    }),
  ].join("\n\n");
}

export function isThreadPromptFrozen(thread: { initialPromptBakeId?: string | null }): boolean {
  return thread.initialPromptBakeId != null;
}
