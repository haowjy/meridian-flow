import type { DocumentProperties } from "@meridian/contracts";
import type { JsonValue } from "@meridian/contracts/threads";
import { MAX_PROPERTIES_TEXT_LENGTH, readFrontmatter } from "@meridian/markup/frontmatter";
import YAML from "yaml";

export function parseDocumentProperties(text: string): DocumentProperties {
  const read = readFrontmatter(text);
  if (!read.readable) return read.tooLarge ? tooLarge(text) : unreadable(text);
  return {
    entries: read.entries.map(({ key, value, node }) => ({
      key,
      value,
      source: isShownAsSource(value) ? sourceOf(text, node, read.document) : null,
    })),
    aliases: read.aliases,
    unreadable: false,
    truncated: false,
    text,
  };
}

function unreadable(text: string): DocumentProperties {
  return { entries: [], aliases: [], unreadable: true, truncated: false, text };
}

function tooLarge(text: string): DocumentProperties {
  const head = text.slice(0, MAX_PROPERTIES_TEXT_LENGTH);
  const lineEnd = head.lastIndexOf("\n");
  return { ...unreadable(lineEnd > 0 ? head.slice(0, lineEnd) : head), truncated: true };
}

function isShownAsSource(value: JsonValue): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return typeof value === "object" && value !== null && Object.keys(value).length > 0;
}

function sourceOf(text: string, node: unknown, document: YAML.Document): string | null {
  const target = YAML.isAlias(node) ? node.resolve(document) : node;
  if (!YAML.isNode(target) || !target.range) return null;
  const [start, end] = target.range;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const startsLine = text.slice(lineStart, start).trim() === "";
  const lines = text
    .slice(startsLine ? lineStart : start, end)
    .trimEnd()
    .split("\n");
  if (!startsLine) return lines.join("\n");
  const indent = Math.min(
    ...lines
      .filter((line) => line.trim() !== "")
      .map((line) => line.length - line.trimStart().length),
  );
  return lines.map((line) => line.slice(indent)).join("\n");
}
