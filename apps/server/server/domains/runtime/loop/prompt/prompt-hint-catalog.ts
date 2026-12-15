export type PromptHint = {
  text: string;
  placement: "system" | readonly string[];
};

export const PROMPT_HINT_CATALOG = {
  "writer-names": {
    text: "When talking to the writer, use titles or sidebar names in place of tool addresses.",
    placement: "system",
  },
} satisfies Record<string, PromptHint>;

export type PromptHintName = keyof typeof PROMPT_HINT_CATALOG;

export const PROMPT_HINT_NAMES = Object.keys(PROMPT_HINT_CATALOG) as PromptHintName[];
