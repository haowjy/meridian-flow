import { PluginKey } from "@tiptap/pm/state";

export type FrontmatterUiAction = "open" | "add";

export type FrontmatterUiState = {
  token: number;
  action: FrontmatterUiAction | null;
};

export type FrontmatterUiMeta = { action: FrontmatterUiAction };

export const frontmatterUiKey = new PluginKey<FrontmatterUiState>("frontmatter-ui");
