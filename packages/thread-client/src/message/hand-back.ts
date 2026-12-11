import type { UserMessageBlock } from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { HandBackResult } from "@meridian/contracts/threads";
import { type MarkupCodec, markdownCodec, UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { referenceNode } from "./occurrences";
import type { MessageDoc, MessageInlineNode, MessageMark } from "./types";

let cachedCodec: MarkupCodec | null = null;
function documentMarkdownCodec(): MarkupCodec {
  if (!cachedCodec) cachedCodec = markdownCodec({ schema: buildDocumentSchema() });
  return cachedCodec;
}

const COMPOSER_MARKS = new Set(["strong", "em", "code", "strike", "link"]);

type Sentinel = {
  format(id: number): string;
  re: RegExp;
};

function createSentinel(rawText: string): Sentinel {
  let tag = "M";
  while (rawText.includes(`\uE000${tag}`)) tag += "M";
  return {
    format: (id: number) => `\uE000${tag}:${id}\uE001`,
    re: new RegExp(`\uE000${tag}:(\\d+)\uE001`, "g"),
  };
}

type InlinePlaceholder = {
  node: MessageInlineNode;
  fallbackText: string;
};

function spelledLabel(text: string): string {
  if (!text.startsWith("[")) return text;
  let label = "";
  for (let index = 1; index < text.length; index += 1) {
    const character = text[index] as string;
    if (character === "\\" && index + 1 < text.length) {
      index += 1;
      label += text[index];
    } else if (character === "]") return label;
    else label += character;
  }
  return text;
}

function replaceSentinelsWithFallback(
  value: string,
  placeholders: readonly InlinePlaceholder[],
  sentinel: Sentinel,
): string {
  return value.replace(
    sentinel.re,
    (match, rawIndex: string) => placeholders[Number(rawIndex)]?.fallbackText ?? match,
  );
}

function expandText(
  value: string,
  placeholders: readonly InlinePlaceholder[],
  sentinel: Sentinel,
  marks?: readonly MessageMark[],
): MessageDoc[] {
  const out: MessageDoc[] = [];
  const pushText = (segment: string) => {
    const lines = segment.split("\n");
    lines.forEach((line, lineIndex) => {
      if (lineIndex > 0) out.push({ type: "hard_break" });
      if (line)
        out.push(
          marks?.length ? { type: "text", text: line, marks } : { type: "text", text: line },
        );
    });
  };
  let cursor = 0;
  sentinel.re.lastIndex = 0;
  for (let match = sentinel.re.exec(value); match !== null; match = sentinel.re.exec(value)) {
    if (match.index > cursor) pushText(value.slice(cursor, match.index));
    const placeholder = placeholders[Number(match[1])];
    if (placeholder) {
      out.push(marks?.length ? { ...placeholder.node, marks } : placeholder.node);
    }
    cursor = match.index + match[0].length;
  }
  if (cursor < value.length) pushText(value.slice(cursor));
  return out;
}

function normalizeInlines(
  nodes: readonly MessageDoc[] | undefined,
  placeholders: readonly InlinePlaceholder[],
  sentinel: Sentinel,
): MessageDoc[] {
  const out: MessageDoc[] = [];
  for (const node of nodes ?? []) {
    if (node.type === "text" && typeof node.text === "string") {
      const marks = node.marks?.filter((mark) => COMPOSER_MARKS.has(mark.type));
      out.push(...expandText(node.text, placeholders, sentinel, marks));
      continue;
    }
    if (node.type === "hard_break") {
      out.push({ type: "hard_break" });
      continue;
    }
    if (node.type === "reference") {
      const href = typeof node.attrs?.href === "string" ? node.attrs.href : "";
      const label = typeof node.attrs?.label === "string" ? node.attrs.label : href;
      const title = typeof node.attrs?.title === "string" ? node.attrs.title : null;
      if (label) {
        out.push(
          ...expandText(
            label,
            placeholders,
            sentinel,
            href ? [{ type: "link", attrs: { href, title } }] : undefined,
          ),
        );
      }
      continue;
    }
    if (node.type === "image") {
      const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
      const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
      out.push(...expandText(`![${alt}](${src})`, placeholders, sentinel));
      continue;
    }
    if (node.content) out.push(...normalizeInlines(node.content, placeholders, sentinel));
  }
  return out;
}

function normalizeCodeBlock(
  node: MessageDoc,
  placeholders: readonly InlinePlaceholder[],
  sentinel: Sentinel,
): MessageDoc {
  const raw = (node.content ?? []).map((child) => child.text ?? "").join("");
  const text = replaceSentinelsWithFallback(raw, placeholders, sentinel);
  return {
    type: "code_block",
    ...(node.attrs ? { attrs: node.attrs } : {}),
    ...(text ? { content: [{ type: "text", text }] } : {}),
  };
}

function isPlainParagraph(node: MessageDoc | undefined): boolean {
  if (node?.type !== "paragraph") return false;
  if (node.attrs?.level != null) return false;
  return typeof node.attrs?.path !== "string" || node.attrs.path.length === 0;
}

function blocksOf(blocks: readonly UserMessageBlock[]): MessageDoc[] {
  const rawText = blocks.map((block) => (block.type === "text" ? block.text : "")).join("");
  const sentinel = createSentinel(rawText);
  const placeholders: InlinePlaceholder[] = [];
  let markdown = "";
  const pushPlaceholder = (node: MessageInlineNode, fallbackText: string) => {
    const id = placeholders.length;
    placeholders.push({ node, fallbackText });
    markdown += sentinel.format(id);
  };

  for (const block of blocks) {
    if (block.type === "text") {
      markdown += block.text;
    } else if (block.type === "skill") {
      pushPlaceholder(
        {
          type: "composerSkill",
          attrs: { slug: block.slug, name: block.name, description: block.description },
        },
        block.text,
      );
    } else if (block.kind === "folder") {
      if (parseRequestId(block.folderId)) {
        pushPlaceholder(
          referenceNode({
            kind: "folder",
            folderId: block.folderId,
            uri: block.uri,
            label: spelledLabel(block.text),
          }),
          block.text,
        );
      } else {
        markdown += block.text;
      }
    } else if (parseRequestId(block.documentId)) {
      pushPlaceholder(
        referenceNode({
          kind: "document",
          documentId: block.documentId,
          uri: block.uri,
          label: spelledLabel(block.text),
        }),
        block.text,
      );
    } else {
      markdown += block.text;
    }
  }

  if (!markdown) return [{ type: "paragraph" }];
  const codec = documentMarkdownCodec();
  const parsed = codec.parseWithBlockRanges(markdown);
  if (parsed.blocks.length === 0) return [{ type: "paragraph" }];

  const out: MessageDoc[] = [];
  parsed.blocks.forEach((pmBlock, index) => {
    const json = pmBlock.toJSON() as MessageDoc;
    const range = parsed.blockRanges[index] ?? null;
    let emitted: MessageDoc[];
    if (json.type === "paragraph") {
      const content = normalizeInlines(json.content, placeholders, sentinel);
      emitted = [
        {
          type: "paragraph",
          ...(json.attrs ? { attrs: json.attrs } : {}),
          ...(content.length ? { content } : {}),
        },
      ];
    } else if (json.type === "code_block") {
      emitted = [normalizeCodeBlock(json, placeholders, sentinel)];
    } else if (json.type === "horizontal_rule") {
      emitted = [{ type: "horizontal_rule", ...(json.attrs ? { attrs: json.attrs } : {}) }];
    } else {
      const raw = range
        ? markdown.slice(range.from, range.to)
        : codec
            .serializeBlocks([pmBlock], UNSCOPED_DOCUMENT_LINKS)
            .map((entry) => entry.body)
            .join("\n\n");
      emitted = raw.split(/\r?\n/).map((line) => {
        const content = expandText(line, placeholders, sentinel);
        return content.length ? { type: "paragraph", content } : { type: "paragraph" };
      });
    }
    if (index > 0 && isPlainParagraph(out.at(-1)) && isPlainParagraph(emitted[0])) {
      const prevRange = parsed.blockRanges[index - 1] ?? null;
      const blankLines =
        prevRange && range
          ? Math.max(0, (markdown.slice(prevRange.to, range.from).match(/\n/g)?.length ?? 1) - 1)
          : 1;
      for (let i = 0; i < blankLines; i += 1) out.push({ type: "paragraph" });
    }
    out.push(...emitted);
  });
  return out;
}

export function composerDocFromHandedBack(handedBack: HandBackResult["handedBack"]): MessageDoc {
  const content: MessageDoc[] = [];
  handedBack.forEach((message, index) => {
    if (index) content.push({ type: "paragraph" });
    content.push(...blocksOf(message.blocks));
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

function hasContent(node: MessageDoc): boolean {
  if (node.type === "text") return !!node.text;
  if (
    node.type === "composerSkill" ||
    node.type === "reference" ||
    node.type === "hard_break" ||
    node.type === "horizontal_rule"
  )
    return true;
  return (node.content ?? []).some(hasContent);
}

export function prependMessageDoc(returned: MessageDoc, current: MessageDoc | null): MessageDoc {
  const above = returned.content ?? [];
  if (!current || !hasContent(current)) return { type: "doc", content: above };
  return { type: "doc", content: [...above, { type: "paragraph" }, ...(current.content ?? [])] };
}
