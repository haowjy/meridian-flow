import type { DocumentProperties } from "@meridian/contracts";
import { markdownParser, markdownPlainText } from "@meridian/markup";
import { readFrontmatter, splitFrontmatter } from "@meridian/markup/frontmatter";

export type PreviewBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list-item"; text: string };

const MAX_PREVIEW_BLOCKS = 7;
// A preview shows a few opening blocks; parsing the head keeps a long chapter's hover cheap.
const PREVIEW_SOURCE_CHARS = 8_000;
const parser = markdownParser().freeze();

/** Headings and opening prose lines of a document, without markup or front matter, for the miniature hover preview. */
export function parseMarkdownPreview(markdown: string): PreviewBlock[] {
  const { body } = splitFrontmatter(markdown);
  const blocks: PreviewBlock[] = [];
  const push = (block: PreviewBlock) => {
    if (block.text && blocks.length < MAX_PREVIEW_BLOCKS) blocks.push(block);
  };
  const text = (node: Parameters<typeof markdownPlainText>[0]) =>
    markdownPlainText(node).replace(/\s+/g, " ").trim();
  for (const node of parser.parse(body.slice(0, PREVIEW_SOURCE_CHARS)).children) {
    if (blocks.length >= MAX_PREVIEW_BLOCKS) break;
    if (node.type === "heading") {
      push({ kind: "heading", level: Math.min(3, node.depth) as 1 | 2 | 3, text: text(node) });
    } else if (node.type === "list") {
      for (const item of node.children) push({ kind: "list-item", text: text(item) });
    } else if (node.type === "paragraph" || node.type === "blockquote") {
      push({ kind: "paragraph", text: text(node) });
    }
  }
  return blocks;
}

export type FormattedProperty = { key: string; value: string };

/** Properties from a leading YAML front matter block, for documents that store them inline. */
export function parseFrontmatterProperties(markdown: string, maxEntries = 4): FormattedProperty[] {
  const { frontmatter } = splitFrontmatter(markdown);
  const read = frontmatter ? readFrontmatter(frontmatter.text) : null;
  return read?.readable ? formatEntries(read.entries, maxEntries) : [];
}

export function formatPreviewProperties(
  properties: DocumentProperties | undefined,
  maxEntries = 4,
): FormattedProperty[] {
  if (!properties || properties.unreadable) return [];
  return formatEntries(properties.entries, maxEntries);
}

function formatEntries(
  entries: readonly { key: string; value: unknown }[],
  maxEntries: number,
): FormattedProperty[] {
  const result: FormattedProperty[] = [];
  for (const entry of entries) {
    if (result.length >= maxEntries) break;
    const formatted = formatPropertyValue(entry.value);
    if (!formatted) continue;
    result.push({ key: entry.key, value: formatted });
  }
  return result;
}

function formatPropertyValue(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    return value
      .map((item) => formatPropertyValue(item))
      .filter(Boolean)
      .slice(0, 3)
      .join(", ");
  }
  return "";
}
