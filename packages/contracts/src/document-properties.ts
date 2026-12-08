import type { JsonValue } from "./threads/index.js";

export type DocumentProperties = {
  entries: Array<{ key: string; value: JsonValue; source: string | null }>;
  aliases: string[];
  unreadable: boolean;
  truncated: boolean;
  text: string;
};

export type SpacePropertySuggestions = {
  keys: string[];
  listValues: Array<[key: string, values: string[]]>;
};
