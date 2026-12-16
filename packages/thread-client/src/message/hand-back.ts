import type { UserMessageBlock } from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { HandBackResult } from "@meridian/contracts/threads";
import { UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import { COMPOSER_MARKS, createSentinel, messageMarkdownCodec, type Sentinel } from "./codec";
import { foldedNode, referenceNode } from "./occurrences";
import type { MessageDoc, MessageInlineNode, MessageMark } from "./types";

type InlinePlaceholder = {
  node: MessageInlineNode;
  fallbackText: string;
};

function parseSpelledReference(text: string): { label: string; code: "html" | "markdown" | null } {
  if (text.startsWith("<a ")) {
    const start = text.indexOf(">");
    const end = text.lastIndexOf("</a>");
    if (start !== -1 && end > start) {
      let inner = text.slice(start + 1, end);
      const htmlCode = inner.startsWith("<code>") && inner.endsWith("</code>");
      if (htmlCode) inner = inner.slice("<code>".length, -"</code>".length);
      return {
        label: inner
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .replaceAll("&quot;", '"')
          .replaceAll("&amp;", "&"),
        code: htmlCode ? "html" : null,
      };
    }
  }
  if (!text.startsWith("[")) return { label: text, code: null };
  const codeMatch = text.match(/^\[(`+)([\s\S]*?)\1\]\(/);
  if (codeMatch) {
    let inner = codeMatch[2] ?? "";
    if (
      inner.length >= 2 &&
      inner.startsWith(" ") &&
      inner.endsWith(" ") &&
      inner.trim().length > 0
    ) {
      inner = inner.slice(1, -1);
    }
    return { label: inner.replaceAll("\\|", "|"), code: "markdown" };
  }
  let label = "";
  for (let index = 1; index < text.length; index += 1) {
    const character = text[index] as string;
    if (character === "\\" && index + 1 < text.length) {
      index += 1;
      label += text[index];
    } else if (character === "]") return { label, code: null };
    else label += character;
  }
  return { label: text, code: null };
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
      const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
      if (!src) continue;
      out.push({
        type: "image",
        attrs: {
          src,
          alt: typeof node.attrs?.alt === "string" ? node.attrs.alt : null,
          title: typeof node.attrs?.title === "string" ? node.attrs.title : null,
          width:
            typeof node.attrs?.width === "number" && Number.isFinite(node.attrs.width)
              ? node.attrs.width
              : null,
        },
      });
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

function assertNever(value: never): never {
  throw new Error(`Unexpected user message block: ${JSON.stringify(value)}`);
}

function blocksOf(blocks: readonly UserMessageBlock[]): MessageDoc[] {
  const rawText = blocks.map((block) => (block.type === "text" ? block.text : "")).join("");
  const sentinel = createSentinel(rawText);
  const placeholders: InlinePlaceholder[] = [];
  let markdown = "";
  const pushPlaceholder = (
    node: MessageInlineNode,
    fallbackText: string,
    code: "html" | "markdown" | null = null,
  ) => {
    const id = placeholders.length;
    placeholders.push({ node, fallbackText });
    const token = sentinel.format(id);
    markdown +=
      code === "html" ? `<code>${token}</code>` : code === "markdown" ? `\`${token}\`` : token;
  };

  for (const block of blocks) {
    switch (block.type) {
      case "text":
        markdown += block.text;
        break;
      case "skill":
        pushPlaceholder(
          {
            type: "composerSkill",
            attrs: { slug: block.slug, name: block.name, description: block.description },
          },
          block.text,
        );
        break;
      case "folded":
        pushPlaceholder(foldedNode({ summary: block.summary, text: block.text }), block.text);
        break;
      case "reference":
        if (block.kind === "folder") {
          if (parseRequestId(block.folderId)) {
            const { label, code } = parseSpelledReference(block.text);
            pushPlaceholder(
              referenceNode({
                kind: "folder",
                folderId: block.folderId,
                uri: block.uri,
                label,
              }),
              block.text,
              code,
            );
          } else {
            markdown += block.text;
          }
        } else if (parseRequestId(block.documentId)) {
          const { label, code } = parseSpelledReference(block.text);
          pushPlaceholder(
            referenceNode({
              kind: "document",
              documentId: block.documentId,
              uri: block.uri,
              label,
            }),
            block.text,
            code,
          );
        } else {
          markdown += block.text;
        }
        break;
      default:
        assertNever(block);
    }
  }

  if (!markdown) return [{ type: "paragraph" }];
  const codec = messageMarkdownCodec();
  const parsed = codec.parseWithBlockRanges(markdown);
  if (parsed.blocks.length === 0) return [{ type: "paragraph" }];

  const normalizeBlockJson = (json: MessageDoc): MessageDoc | null => {
    if (json.type === "paragraph") {
      const content = normalizeInlines(json.content, placeholders, sentinel);
      return {
        type: "paragraph",
        ...(json.attrs ? { attrs: json.attrs } : {}),
        ...(content.length ? { content } : {}),
      };
    }
    if (json.type === "code_block") {
      return normalizeCodeBlock(json, placeholders, sentinel);
    }
    if (json.type === "horizontal_rule") {
      return { type: "horizontal_rule", ...(json.attrs ? { attrs: json.attrs } : {}) };
    }
    if (json.type === "table") {
      const rows = (json.content ?? [])
        .filter((row) => row.type === "table_row")
        .map((row) => ({
          type: "table_row",
          ...(row.attrs ? { attrs: row.attrs } : {}),
          content: (row.content ?? [])
            .filter((cell) => cell.type === "table_header" || cell.type === "table_cell")
            .map((cell) => {
              const cellContent = (cell.content ?? [])
                .map(normalizeBlockJson)
                .filter((block): block is MessageDoc => block !== null);
              return {
                type: cell.type,
                ...(cell.attrs ? { attrs: cell.attrs } : {}),
                content: cellContent.length ? cellContent : [{ type: "paragraph" }],
              };
            }),
        }))
        .filter((row) => row.content.length > 0);
      return rows.length
        ? { type: "table", ...(json.attrs ? { attrs: json.attrs } : {}), content: rows }
        : null;
    }
    return null;
  };

  const out: MessageDoc[] = [];
  parsed.blocks.forEach((pmBlock, index) => {
    const json = pmBlock.toJSON() as MessageDoc;
    const range = parsed.blockRanges[index] ?? null;
    const normalized = normalizeBlockJson(json);
    if (normalized) {
      out.push(normalized);
      return;
    }
    const raw = range
      ? markdown.slice(range.from, range.to)
      : codec
          .serializeBlocks([pmBlock], UNSCOPED_DOCUMENT_LINKS)
          .map((entry) => entry.body)
          .join("\n\n");
    const content = expandText(raw.replace(/\r\n?/g, "\n"), placeholders, sentinel);
    out.push(content.length ? { type: "paragraph", content } : { type: "paragraph" });
  });
  return out;
}

export function composerDocFromHandedBack(handedBack: HandBackResult["handedBack"]): MessageDoc {
  const content: MessageDoc[] = [];
  for (const message of handedBack) {
    content.push(...blocksOf(message.blocks));
  }
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

function hasContent(node: MessageDoc): boolean {
  if (node.type === "text") return !!node.text;
  if (
    node.type === "composerSkill" ||
    node.type === "composerFolded" ||
    node.type === "reference" ||
    node.type === "image" ||
    node.type === "table" ||
    node.type === "hard_break" ||
    node.type === "horizontal_rule"
  )
    return true;
  return (node.content ?? []).some(hasContent);
}

export function prependMessageDoc(returned: MessageDoc, current: MessageDoc | null): MessageDoc {
  const above = returned.content ?? [];
  if (!current || !hasContent(current)) return { type: "doc", content: above };
  return { type: "doc", content: [...above, ...(current.content ?? [])] };
}
