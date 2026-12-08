import type { DocumentProperties } from "@meridian/contracts";

export type PreviewBlock =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list-item"; text: string };

const MAX_PREVIEW_BLOCKS = 7;

/**
 * Extracts a compact list of headings and opening prose lines from Markdown
 * for the low-fidelity miniature hover preview. Strips leading YAML frontmatter.
 */
export function parseMarkdownPreview(markdown: string): PreviewBlock[] {
  const body = stripFrontmatter(markdown);
  const lines = body.split(/\r?\n/);
  const blocks: PreviewBlock[] = [];
  let inCodeFence = false;
  let paragraphLines: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const joined = cleanInlineMarkdown(paragraphLines.join(" ").trim());
    paragraphLines = [];
    if (joined) blocks.push({ kind: "paragraph", text: joined });
  };

  for (const rawLine of lines) {
    if (blocks.length >= MAX_PREVIEW_BLOCKS) break;
    const trimmed = rawLine.trim();

    if (/^```|^~~~/.test(trimmed)) {
      flushParagraph();
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    if (!trimmed) {
      flushParagraph();
      continue;
    }

    // Skip horizontal rules and HTML comments.
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed) || /^<!--.*-->$/.test(trimmed)) {
      flushParagraph();
      continue;
    }

    const heading = /^(#{1,3})\s+(.+?)\s*#*$/.exec(trimmed);
    if (heading) {
      flushParagraph();
      const level = Math.min(3, heading[1]?.length ?? 1) as 1 | 2 | 3;
      const text = cleanInlineMarkdown(heading[2] ?? "");
      if (text) blocks.push({ kind: "heading", level, text });
      continue;
    }

    const listItem = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/.exec(trimmed);
    if (listItem) {
      flushParagraph();
      const text = cleanInlineMarkdown(listItem[1] ?? "");
      if (text) blocks.push({ kind: "list-item", text });
      continue;
    }

    const quote = /^>\s?(.*)$/.exec(trimmed);
    paragraphLines.push(quote ? (quote[1] ?? "") : trimmed);
  }

  if (blocks.length < MAX_PREVIEW_BLOCKS) flushParagraph();
  return blocks.slice(0, MAX_PREVIEW_BLOCKS);
}

function stripFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/^\uFEFF/, "");
  if (!/^---\r?\n/.test(normalized)) return normalized;
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(normalized);
  return match ? normalized.slice(match[0].length) : normalized;
}

function cleanInlineMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/~~(.*?)~~/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

export type FormattedProperty = { key: string; value: string };

/**
 * Extracts simple top-level `key: value` entries from a leading YAML frontmatter block
 * when the document stores its properties inline in Markdown.
 */
export function parseFrontmatterProperties(markdown: string, maxEntries = 4): FormattedProperty[] {
  const normalized = markdown.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(normalized);
  if (!match) return [];
  const block = match[1] ?? "";
  const result: FormattedProperty[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    if (result.length >= maxEntries) break;
    // Skip indented continuation lines, comments, and blank lines.
    if (!rawLine || /^\s/.test(rawLine) || rawLine.startsWith("#")) continue;
    const colon = rawLine.indexOf(":");
    if (colon <= 0) continue;
    const key = rawLine.slice(0, colon).trim();
    const rawValue = rawLine
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (!key || !rawValue) continue;
    result.push({ key, value: rawValue });
  }
  return result;
}

export function formatPreviewProperties(
  properties: DocumentProperties | undefined,
  maxEntries = 4,
): FormattedProperty[] {
  if (!properties || properties.unreadable || properties.entries.length === 0) return [];
  const result: FormattedProperty[] = [];
  for (const entry of properties.entries) {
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
