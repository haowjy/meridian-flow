import type { Tool } from "@meridian-flow/runtime/gateway";
import { type ActivatedSkillBody, formatInvokedSkills } from "./activated-skills.js";
import { DOCUMENT_DIALECT_CORE_INSTRUCTION } from "./system-instructions/document-dialect.js";
import { RUNTIME_URI_SYSTEM_INSTRUCTION } from "./system-instructions/runtime-uris.js";

export type PromptInventoryListing = { slug: string; name: string; description: string };

export type NamedSubagentListing = PromptInventoryListing & { modelOptions?: string[] };

export interface AssembleComposedSystemPromptInput {
  /** Defaults to "inApp". A connected-app chat gets this text as its `space open` guide. */
  surface?: "inApp" | "connectedApp";
  basePrompt?: string | null;
  appendPrompt?: string | null;
  availableSkills?: readonly PromptInventoryListing[];
  preloadedSkills?: readonly ActivatedSkillBody[];
  namedSubagents?: readonly NamedSubagentListing[];
  deferredTools?: readonly Tool[];
  subagentGuidance?: string | null;
  permissionGuidance?: string | null;
  /** Connected-app guide only: the Agent the chat runs, and where its tools and the app's differ. */
  connectedAppAgent?: ConnectedAppAgent;
}

export interface ConnectedAppAgent {
  name: string;
  /** Tools the connected app lists that this Agent doesn't use. */
  withheldTools: readonly string[];
  /** Tools this Agent's instructions name that the connected app doesn't have. */
  missingTools: readonly string[];
}

// Stands in while the No Agent chat's own instructions are empty, so a connected app's model is
// told what Flow is for before the reference sections.
const CONNECTED_APP_BASE_PROMPT =
  "You are cowriting fiction with the writer in their Meridian Flow Space: read their documents before you change them, and edit them directly.";

const CONNECTED_APP_INSTRUCTION = [
  "# Working from a connected app",
  "",
  "- Your edits land in the Space at once; the writer sees each one in Flow and can undo it there.",
  "- Pass the `chat` handle `space open` returned (e.g. `ashen-vale/c14`) as `chat` on every call. Name other chats in this Space by their short ref (`c14`, `p7`).",
  "- Changes the writer makes in Flow, and messages or reports from other Flow chats, arrive in a `<system_update>` with a later Flow tool result.",
  "- When a `flow.chat.inbox` event arrives, something is waiting for this chat: make a Flow call on it (any read, such as `ls`) to receive it.",
  '- Drafts belong to a Work. When this chat is not in a Work, switch to a Work with `work switch` (creating one with `work create` first if needed), then `work write_into "new"`.',
].join("\n");

// Every section here is frozen into the thread's prompt bake for KV-cache reuse.
// Only add static or session-lifetime data (and certify any new field in
// CERTIFIED_STATIC_SYSTEM_PROMPT_FIELDS in context-builder.test.ts). Anything dynamic
// (live state, timestamps, per-turn changes) belongs in appended <system_update> turns,
// tool results, or invoked skills.
export function assembleComposedSystemPrompt(input: AssembleComposedSystemPromptInput): string {
  const connectedApp = input.surface === "connectedApp";
  return [
    connectedApp && !input.basePrompt?.trim() ? CONNECTED_APP_BASE_PROMPT : input.basePrompt,
    input.appendPrompt,
    connectedApp ? CONNECTED_APP_INSTRUCTION : undefined,
    connectedApp && input.connectedAppAgent
      ? connectedAppAgentSection(input.connectedAppAgent)
      : undefined,
    input.permissionGuidance,
    input.subagentGuidance,
    RUNTIME_URI_SYSTEM_INSTRUCTION,
    DOCUMENT_DIALECT_CORE_INSTRUCTION,
    input.preloadedSkills?.length ? formatInvokedSkills(input.preloadedSkills) : undefined,
    inventorySection("# Skills", input.availableSkills, "Invoke one with the `skill` tool."),
    inventorySection(
      "# Subagents",
      input.namedSubagents,
      connectedApp ? "Name one as `agent` in `spawn`." : undefined,
    ),
    deferredToolsSection(input.deferredTools),
  ]
    .filter((section): section is string => Boolean(section && section.trim().length > 0))
    .join("\n\n");
}

// Agent instructions are written for Flow's own runtime; this tells the client's model what
// differs when it follows them.
function connectedAppAgentSection({
  name,
  withheldTools,
  missingTools,
}: ConnectedAppAgent): string {
  const tools = (names: readonly string[]) => names.map((tool) => `\`${tool}\``).join(", ");
  return [
    `# Running ${name}`,
    "",
    `- This chat runs ${name}: the instructions above are ${name}'s. Your own model follows them, so ${name}'s model and effort settings don't apply.`,
    withheldTools.length
      ? `- ${name} doesn't use ${tools(withheldTools)}. Calling one answers with that limit; to use them, the writer opens the Space again without \`agent\`.`
      : undefined,
    missingTools.length
      ? [
          `- ${name}'s instructions name Flow tools this app doesn't have: ${tools(missingTools)}.`,
          missingTools.some((tool) => tool !== "ask_user")
            ? " Use your own tools for that work."
            : "",
          missingTools.includes("ask_user")
            ? " Where they say `ask_user`, ask the writer in your reply."
            : "",
        ].join("")
      : undefined,
  ]
    .filter((line): line is string => line !== undefined)
    .join("\n");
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
