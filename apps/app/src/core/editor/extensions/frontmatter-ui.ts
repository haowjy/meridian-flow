import { PluginKey } from "@tiptap/pm/state";

export type FrontmatterUiState = {
  openToken: number;
  addToken: number;
};

export type FrontmatterUiMeta = { action: "open" | "add" };

export const frontmatterUiKey = new PluginKey<FrontmatterUiState>("frontmatter-ui");
