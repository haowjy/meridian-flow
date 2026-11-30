import type { Tool } from "@meridian-flow/runtime/gateway";
import type { HintedTool } from "../tools/types.js";

export const withHints = (facts: string, hints: string) =>
  hints ? `${facts}\n\nHints:\n${hints}` : facts;

export function requestTools(tools: readonly HintedTool[], hintsOn: boolean): Tool[] {
  return tools.map(({ hints, ...tool }) =>
    hintsOn && hints ? { ...tool, description: withHints(tool.description ?? "", hints) } : tool,
  );
}

export const requestSystemPrompt = (facts: string, hints: string, hintsOn: boolean) =>
  hintsOn ? withHints(facts, hints) : facts;
