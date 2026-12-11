import type { UserMessageBlock } from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { HandBackResult } from "@meridian/contracts/threads";
import { type MarkupCodec, markdownCodec } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { referenceNode } from "./occurrences";
import type { MessageDoc, MessageInlineNode, MessageMark } from "./types";

let cachedCodec: MarkupCodec | null = null;
function documentMarkdownCodec(): MarkupCodec {
  if (!cachedCodec) cachedCodec = markdownCodec({ schema: buildDocumentSchema() });
  return cachedCodec;
}

const SENTINEL_RE = /\uE000(\d+)\uE001/g;
const COMPOSER_MARKS = new Set(["strong", "em", "code", "strike", "link"]);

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

function uriName(uri: string): string {
  const last = uri.split(/[?#]/)[0]?.split("/").filter(Boolean).at(-1);
  return last || uri;
}

function replaceSentinelsWithFallback(
  value: string,
  placeholders: readonly InlinePlaceholder[],
): string {
  return value.replace(
    SENTINEL_RE,
    (match, rawIndex: string) => placeholders[Number(rawIndex)]?.fallbackText ?? match,
  );
}

function expandText(
  value: string,
  placeholders: readonly InlinePlaceholder[],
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
  SENTINEL_RE.lastIndex = 0;
  for (let match = SENTINEL_RE.exec(value); match !== null; match = SENTINEL_RE.exec(value)) {
    if (match.index > cursor) pushText(value.slice(cursor, match.index));
    const placeholder = placeholders[Number(match[1])];
    if (placeholder) out.push(placeholder.node);
    cursor = match.index + match[0].length;
  }
  if (cursor < value.length) pushText(value.slice(cursor));
  return out;
}

function normalizeInlines(
  nodes: readonly MessageDoc[] | undefined,
  placeholders: readonly InlinePlaceholder[],
): MessageDoc[] {
  const out: MessageDoc[] = [];
  for (const node of nodes ?? []) {
    if (node.type === "text" && typeof node.text === "string") {
      const marks = node.marks?.filter((mark) => COMPOSER_MARKS.has(mark.type));
      out.push(...expandText(node.text, placeholders, marks));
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
            href ? [{ type: "link", attrs: { href, title } }] : undefined,
          ),
        );
      }
      continue;
    }
    if (node.type === "image") {
      const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : "";
      const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
      out.push(...expandText(`![${alt}](${src})`, placeholders));
      continue;
    }
    if (node.content) out.push(...normalizeInlines(node.content, placeholders));
  }
  return out;
}

function normalizeCodeBlock(
  node: MessageDoc,
  placeholders: readonly InlinePlaceholder[],
): MessageDoc {
  const raw = (node.content ?? []).map((child) => child.text ?? "").join("");
  const text = replaceSentinelsWithFallback(raw, placeholders);
  return {
    type: "code_block",
    ...(node.attrs ? { attrs: node.attrs } : {}),
    ...(text ? { content: [{ type: "text", text }] } : {}),
  };
}

function blocksOf(blocks: readonly UserMessageBlock[]): MessageDoc[] {
  const placeholders: InlinePlaceholder[] = [];
  let markdown = "";
  const pushPlaceholder = (node: MessageInlineNode, fallbackText: string) => {
    const id = placeholders.length;
    placeholders.push({ node, fallbackText });
    markdown += `\uE000${id}\uE001`;
  };

  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index] as UserMessageBlock;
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
    } else if (block.type === "reference") {
      if (block.kind === "folder") {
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
        continue;
      }
      const next = blocks[index + 1];
      const hasImage =
        next?.type === "image" && next.documentId === block.documentId && next.uri === block.uri;
      if (hasImage) index += 1;
      if (parseRequestId(block.documentId)) {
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
    } else {
      if (parseRequestId(block.documentId)) {
        pushPlaceholder(
          referenceNode({
            kind: "document",
            documentId: block.documentId,
            uri: block.uri,
            label: uriName(block.uri),
          }),
          block.uri,
        );
      } else {
        markdown += block.uri;
      }
    }
  }

  if (!markdown) return [{ type: "paragraph" }];
  const parsed = documentMarkdownCodec().parse(markdown);
  if (parsed.blocks.length === 0) return [{ type: "paragraph" }];

  return parsed.blocks.map((pmBlock): MessageDoc => {
    const json = pmBlock.toJSON() as MessageDoc;
    if (json.type === "paragraph") {
      const content = normalizeInlines(json.content, placeholders);
      return {
        type: "paragraph",
        ...(json.attrs ? { attrs: json.attrs } : {}),
        ...(content.length ? { content } : {}),
      };
    }
    if (json.type === "code_block") return normalizeCodeBlock(json, placeholders);
    if (json.type === "horizontal_rule") {
      return { type: "horizontal_rule", ...(json.attrs ? { attrs: json.attrs } : {}) };
    }
    const content = expandText(pmBlock.textContent, placeholders);
    return content.length ? { type: "paragraph", content } : { type: "paragraph" };
  });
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
