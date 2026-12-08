import type { JsonValue } from "@meridian/contracts/threads";
import type { Node as PMNode } from "prosemirror-model";
import YAML from "yaml";

export type SourceRange = { from: number; to: number };
export type Frontmatter = SourceRange & {
  kind: "frontmatter";
  text: string;
};
export type FrontmatterSplit = {
  frontmatter: Frontmatter | null;
  body: string;
};

export function splitFrontmatter(source: string): FrontmatterSplit {
  const opening = /^(?:\uFEFF)?---[ \t]*\r?\n/.exec(source);
  if (!opening) return { frontmatter: null, body: source };
  const closing = /^---[ \t]*(?:\r?\n|$)/gm;
  closing.lastIndex = opening[0].length;
  const end = closing.exec(source);
  if (!end) return { frontmatter: null, body: source };
  const to = end.index + end[0].length;
  return {
    frontmatter: {
      kind: "frontmatter",
      from: 0,
      to,
      text: source.slice(opening[0].length, end.index),
    },
    body: source.slice(to),
  };
}

export const MAX_PROPERTIES_TEXT_LENGTH = 32_768;
const MAX_NODES = 10_000;
const MAX_DEPTH = 32;

class NotReadable extends Error {}

export interface FrontmatterEntry {
  key: string;
  value: JsonValue;
  node: unknown;
}

export type ReadFrontmatter =
  | {
      readable: true;
      entries: FrontmatterEntry[];
      aliases: string[];
      properties: Record<string, JsonValue>;
      document: YAML.Document;
    }
  | { readable: false; tooLarge: boolean };

export function readFrontmatter(text: string): ReadFrontmatter {
  if (text.length > MAX_PROPERTIES_TEXT_LENGTH) return { readable: false, tooLarge: true };
  try {
    return parseBounded(text) ?? { readable: false, tooLarge: false };
  } catch {
    return { readable: false, tooLarge: false };
  }
}

export function frontmatterProperties(
  firstBlock: PMNode | undefined,
): Record<string, JsonValue> | null {
  if (firstBlock?.type.name !== "frontmatter") return null;
  const read = readFrontmatter(firstBlock.textContent);
  return read.readable ? read.properties : null;
}

export function frontmatterAliases(text: string): string[] {
  const read = readFrontmatter(text);
  return read.readable ? read.aliases : [];
}

export function aliasesFromProperties(
  properties: Record<string, JsonValue> | null | undefined,
): string[] {
  const value = properties && Object.hasOwn(properties, "aliases") ? properties.aliases : undefined;
  if (typeof value === "string") return [value];
  return Array.isArray(value)
    ? value.filter((alias): alias is string => typeof alias === "string")
    : [];
}

function parseBounded(text: string): ReadFrontmatter | null {
  const document = YAML.parseDocument(text, { version: "1.2", schema: "core" });
  // Errors include duplicate keys, which stay as written instead of one silently winning.
  // Warnings include a tag the core schema does not know, whose meaning we would lose.
  if (document.errors.length > 0 || document.warnings.length > 0) return null;
  if (document.contents === null) {
    return { readable: true, entries: [], aliases: [], properties: {}, document };
  }
  if (!YAML.isMap(document.contents)) return null;

  const budget = { nodes: 0 };
  const properties: Record<string, JsonValue> = {};
  const entries: FrontmatterEntry[] = document.contents.items.map((pair) => {
    const key = keyText(pair.key);
    const value = convert(pair.value, document, [], budget);
    setOwn(properties, key, value);
    return { key, value, node: pair.value };
  });
  return { readable: true, entries, aliases: aliasesOf(entries), properties, document };
}

function setOwn(target: Record<string, JsonValue>, key: string, value: JsonValue): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

function checkText(text: string): string {
  // Postgres jsonb rejects U+0000 and lone surrogates; rejecting them here keeps
  // certification from failing on hand-written front matter.
  if (text.includes("\0") || /[\uD800-\uDFFF]/u.test(text)) {
    throw new NotReadable("text");
  }
  return text;
}

function keyText(key: unknown): string {
  if (!YAML.isScalar(key) || key.value === null || key.value === undefined) {
    throw new NotReadable("key");
  }
  return checkText(String(key.value));
}

function convert(
  node: unknown,
  document: YAML.Document,
  path: readonly object[],
  budget: { nodes: number },
): JsonValue {
  if (node === null || node === undefined) return null;
  if (++budget.nodes > MAX_NODES || path.length > MAX_DEPTH) throw new NotReadable("budget");
  if (YAML.isAlias(node)) {
    const target = node.resolve(document);
    if (!target || path.includes(target)) throw new NotReadable("alias");
    return convert(target, document, path, budget);
  }
  if (YAML.isScalar(node)) return scalarJson(node.value);
  const inner = [...path, node as object];
  if (YAML.isSeq(node)) return node.items.map((item) => convert(item, document, inner, budget));
  if (YAML.isMap(node)) {
    const map: Record<string, JsonValue> = {};
    for (const pair of node.items)
      setOwn(map, keyText(pair.key), convert(pair.value, document, inner, budget));
    return map;
  }
  throw new NotReadable("node");
}

function scalarJson(value: unknown): JsonValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return checkText(value);
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : String(value);
  return checkText(String(value));
}

function aliasesOf(entries: readonly FrontmatterEntry[]): string[] {
  const value = entries.find((entry) => entry.key === "aliases")?.value;
  if (typeof value === "string") return [value];
  return Array.isArray(value)
    ? value.filter((alias): alias is string => typeof alias === "string")
    : [];
}
