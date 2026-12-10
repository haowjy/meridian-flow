import type { JsonValue } from "./threads/index.js";

export type DocumentProperties = {
  entries: Array<{ key: string; value: JsonValue; source: string | null }>;
  aliases: string[];
  unreadable: boolean;
  truncated: boolean;
  text: string;
};

/** What the browser knows about a Space's properties: names and list values to suggest, and each note's aliases. */
export type SpaceProperties = {
  keys: string[];
  listValues: Array<[key: string, values: string[]]>;
  aliases: Array<[documentId: string, aliases: string[]]>;
};
