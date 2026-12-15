import type { Tool } from "@meridian-flow/runtime/gateway";
import {
  PROMPT_HINT_CATALOG,
  PROMPT_HINT_NAMES,
  type PromptHint,
  type PromptHintName,
} from "./prompt-hint-catalog.js";

const catalogue: Readonly<Record<PromptHintName, PromptHint>> = PROMPT_HINT_CATALOG;

function withHints(facts: string, hints: readonly string[]): string {
  return hints.length ? `${facts}\n\nHints:\n${hints.join("\n")}` : facts;
}

export function renderPromptHints(
  systemPrompt: string,
  tools: Tool[],
  names: readonly PromptHintName[],
) {
  if (!names.length) return { systemPrompt, tools };
  const systemHints: string[] = [];
  const toolHints = new Map<string, string[]>();
  for (const name of PROMPT_HINT_NAMES) {
    if (!names.includes(name)) continue;
    const { text, placement } = catalogue[name];
    if (placement === "system") systemHints.push(text);
    else
      for (const tool of placement) {
        const hints = toolHints.get(tool);
        if (hints) hints.push(text);
        else toolHints.set(tool, [text]);
      }
  }
  return {
    systemPrompt: withHints(systemPrompt, systemHints),
    tools: tools.map((tool) => {
      const hints = toolHints.get(tool.name);
      return hints ? { ...tool, description: withHints(tool.description ?? "", hints) } : tool;
    }),
  };
}
