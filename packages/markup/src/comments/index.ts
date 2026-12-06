import { isMap, isScalar, isSeq, parseDocument, stringify } from "yaml";
import { splitFrontmatter } from "../frontmatter.js";
import { formatMarkdownLink } from "../markdown/marks/link.js";
import { markdownParser } from "../markdown-parse.js";
import type { MarkupCodec, ParsedContent } from "../types.js";

export type CommentFrontmatter = {
  status: "open" | "resolved";
  author: string;
  authorUserId?: string;
  authorThreadId?: string;
  created: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
  quoteLength?: number;
  tags: string[];
};

export type CommentChapterLink = {
  label: string;
  href: string;
};

export type CommentReply = Pick<
  CommentFrontmatter,
  "author" | "authorUserId" | "authorThreadId" | "created"
> & {
  body: string;
};
export type CommentThread = CommentFrontmatter & {
  body: string;
  replies: CommentReply[];
  /** Written as the opening `On [label](href):` paragraph; parsing leaves it out of `body`. */
  chapterLink?: CommentChapterLink;
};
export type ParsedComment = Omit<CommentThread, "chapterLink"> & {
  preview: string;
  replyCount: number;
};

const BOUND_QUOTE_MAX = 400;
const BOUND_QUOTE_EDGE = 200;
export const BOUND_QUOTE_SEPARATOR = " … ";

function safeHead(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return code >= 0xd800 && code <= 0xdbff ? text.slice(0, max - 1) : text.slice(0, max);
}

function safeTail(text: string, max: number): string {
  if (text.length <= max) return text;
  const start = text.length - max;
  const code = text.charCodeAt(start);
  return code >= 0xdc00 && code <= 0xdfff ? text.slice(start + 1) : text.slice(start);
}

function boundQuote(passage: string): { quote: string; quoteLength?: number } {
  if (passage.length <= BOUND_QUOTE_MAX) return { quote: passage };
  return {
    quote: `${safeHead(passage, BOUND_QUOTE_EDGE)}${BOUND_QUOTE_SEPARATOR}${safeTail(passage, BOUND_QUOTE_EDGE)}`,
    quoteLength: passage.length,
  };
}

const QUOTE_CONTEXT = 32;

export type PassageQuote = Pick<CommentFrontmatter, "prefix" | "suffix" | "quoteLength"> & {
  quote: string;
};

/** The stored quote of `passage`, which starts at `start.from` in `start.line` and ends at `end.to` in `end.line`. */
export function passageQuote(
  passage: string,
  start: { line: string; from: number },
  end: { line: string; to: number },
): PassageQuote {
  const prefix = safeTail(start.line.slice(0, start.from), QUOTE_CONTEXT);
  const suffix = safeHead(end.line.slice(end.to), QUOTE_CONTEXT);
  return {
    ...boundQuote(passage),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
  };
}

const parser = markdownParser().freeze();
type MarkdownBlock = ReturnType<typeof parser.parse>["children"][number];
type TextNode = {
  type: string;
  value?: string;
  alt?: string | null;
  children?: readonly TextNode[];
};

const REPLY_DATE =
  /^\s*[·•∙⋅‧–—-]\s*(\d{4}-\d{2}-\d{2}(?:[Tt ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[Zz]|[+-]\d{2}:?\d{2})?)?)(?:\s*·\s*(?:(authorThreadId):\s*)?([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}))?\s*$/i;

function plainText(node: TextNode): string {
  switch (node.type) {
    case "html":
      return "";
    case "break":
      return " ";
    case "root":
    case "blockquote":
    case "list":
    case "listItem":
    case "table":
    case "tableRow":
      return node.children?.map(plainText).join(" ") ?? "";
    default:
      return node.value ?? node.alt ?? node.children?.map(plainText).join("") ?? "";
  }
}

/** End offset of an opening `On [chapter](…):` paragraph, which the service writes and readers skip. */
function chapterLinkHeaderEnd(block: MarkdownBlock | undefined): number | undefined {
  if (block?.type !== "paragraph") return undefined;
  const children = block.children as readonly TextNode[];
  const isHeader =
    children.length === 3 &&
    children[0]?.type === "text" &&
    /^\s*On\s+$/.test(children[0].value ?? "") &&
    children[1]?.type === "link" &&
    plainText(children[1]).length > 0 &&
    children[2]?.type === "text" &&
    /^:\s*$/.test(children[2].value ?? "");
  return isHeader ? block.position?.end.offset : undefined;
}

function readYaml(text: string) {
  const yaml = parseDocument(text);
  return yaml.errors.length === 0 && (isMap(yaml.contents) || yaml.contents === null) ? yaml : null;
}

function scalarText(node: unknown): string | undefined {
  return isScalar(node) &&
    typeof node.value === "string" &&
    !node.value.includes("\0") &&
    !/[\uD800-\uDFFF]/u.test(node.value)
    ? node.value
    : undefined;
}

function positiveInt(node: unknown): number | undefined {
  return isScalar(node) &&
    typeof node.value === "number" &&
    Number.isSafeInteger(node.value) &&
    node.value > 0
    ? node.value
    : undefined;
}

function readFrontmatter(text: string): CommentFrontmatter {
  const yaml = readYaml(text);
  const tags = yaml?.get("tags", true);
  const authorUserId = scalarText(yaml?.get("authorUserId", true));
  const authorThreadId = scalarText(yaml?.get("authorThreadId", true));
  const quote = scalarText(yaml?.get("quote", true));
  const prefix = scalarText(yaml?.get("prefix", true));
  const suffix = scalarText(yaml?.get("suffix", true));
  const quoteLength = positiveInt(yaml?.get("quoteLength", true));
  return {
    status: yaml?.get("status") === "resolved" ? "resolved" : "open",
    author: scalarText(yaml?.get("author", true)) ?? "",
    ...(authorUserId ? { authorUserId } : {}),
    ...(authorThreadId ? { authorThreadId } : {}),
    created: scalarText(yaml?.get("created", true)) ?? "",
    ...(quote ? { quote } : {}),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    ...(quoteLength !== undefined ? { quoteLength } : {}),
    tags: isSeq(tags)
      ? tags.items.flatMap((item) => {
          const text = scalarText(item);
          return text === undefined ? [] : [text];
        })
      : [],
  };
}

function trimBlankLines(source: string): string {
  return source.replace(/^(?:[ \t]*\r?\n)+|(?:\r?\n[ \t]*)+$/g, "");
}

function readReply(block: MarkdownBlock, source: string) {
  if (block.type !== "blockquote") return null;
  const header = block.children[0];
  if (header?.type !== "paragraph") return null;
  const [name, ...tail] = header.children;
  if (name?.type !== "strong" || tail.length !== 1 || tail[0]?.type !== "text") return null;
  const author = plainText(name).trim();
  const [, created, idField, authorId] = REPLY_DATE.exec(tail[0].value) ?? [];
  if (!author || !created) return null;

  const start = block.position?.start.offset;
  const end = block.position?.end.offset;
  const headerEnd = header.position?.end.offset;
  if (start === undefined || end === undefined || headerEnd === undefined) return null;
  // The Markdown parser decides which lines belong to this quote, including lazy continuations.
  const body = trimBlankLines(source.slice(headerEnd, end).replace(/^ {0,3}>[ \t]?/gm, ""));
  return {
    start,
    end,
    reply: {
      author,
      ...(authorId ? (idField ? { authorThreadId: authorId } : { authorUserId: authorId }) : {}),
      created,
      body,
    },
  };
}

export function parseCommentMarkdown(source: string): ParsedComment {
  const { frontmatter, body: markdown } = splitFrontmatter(source);
  const blocks = parser.parse(markdown).children;
  const stripEnd = chapterLinkHeaderEnd(blocks[0]);
  const replies: CommentReply[] = [];
  const opening: string[] = [];
  const text: string[] = [];
  let from = stripEnd ?? 0;
  for (const [index, block] of blocks.entries()) {
    if (index === 0 && stripEnd !== undefined) continue;
    const match = readReply(block, markdown);
    if (match) {
      replies.push(match.reply);
      opening.push(markdown.slice(from, match.start));
      from = match.end;
    } else {
      text.push(plainText(block));
    }
  }
  opening.push(markdown.slice(from));

  return {
    ...readFrontmatter(frontmatter?.text ?? ""),
    body: trimBlankLines(opening.join("")),
    replies,
    preview: Array.from(text.join(" ").replace(/\s+/g, " ").trim())
      .slice(0, 200)
      .join("")
      .trimEnd(),
    replyCount: replies.length,
  };
}

function frontmatterFence(yaml: string): string {
  return `---\n${yaml}---\n`;
}

export function formatCommentReply({
  author,
  authorUserId,
  authorThreadId,
  created,
  body,
}: CommentReply): string {
  const name = author
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[\\*_<>\x60[\]{}~&]/g, "\\$&");
  const attribution = authorUserId ?? (authorThreadId ? `authorThreadId: ${authorThreadId}` : null);
  const header = `> **${name}** · ${created}${attribution ? ` · ${attribution}` : ""}`;
  const lines = trimBlankLines(body)
    .split(/\r?\n/)
    .map((line) => (line ? `> ${line}` : ">"));
  return body.trim() ? [header, ">", ...lines].join("\n") : header;
}

export function parseCommentReplyForAppend(
  codec: Pick<MarkupCodec, "parse">,
  reply: CommentReply,
): ParsedContent {
  const { blocks } = codec.parse(formatCommentReply(reply));
  const [first, ...rest] = blocks;
  // A standalone parse cannot see that the destination might end in another quote.
  const head = first.type.create({ ...first.attrs, path: `|${first.attrs.path}` }, first.content);
  return { blocks: [head, ...rest] };
}

export function formatCommentChapterLink(chapterLink: CommentChapterLink): string {
  return `On ${formatMarkdownLink(chapterLink.label, chapterLink.href)}:`;
}

export function serializeCommentMarkdown({
  body,
  replies,
  chapterLink,
  ...thread
}: CommentThread): string {
  const {
    status,
    author,
    authorUserId,
    authorThreadId,
    created,
    quote,
    prefix,
    suffix,
    quoteLength,
    tags,
  } = thread;
  const yaml = stringify({
    status,
    author,
    ...(authorUserId ? { authorUserId } : {}),
    ...(authorThreadId ? { authorThreadId } : {}),
    created,
    ...(quote ? { quote } : {}),
    ...(prefix ? { prefix } : {}),
    ...(suffix ? { suffix } : {}),
    ...(quoteLength !== undefined ? { quoteLength } : {}),
    tags,
  });
  const opening = chapterLink ? formatCommentChapterLink(chapterLink) : "";
  const blocks = [opening, trimBlankLines(body), ...replies.map(formatCommentReply)].filter(
    Boolean,
  );
  return frontmatterFence(yaml) + (blocks.length ? `\n${blocks.join("\n\n")}\n` : "");
}

type FrontmatterPatch = Partial<Pick<CommentFrontmatter, "status" | "tags">> & {
  quote?: string | null;
  prefix?: string | null;
  suffix?: string | null;
  quoteLength?: number | null;
};

export function updateCommentFrontmatter(source: string, patch: FrontmatterPatch): string {
  const { status, tags, quote, prefix, suffix, quoteLength } = patch;
  if (
    status === undefined &&
    tags === undefined &&
    quote === undefined &&
    prefix === undefined &&
    suffix === undefined &&
    quoteLength === undefined
  )
    return source;
  const { frontmatter, body } = splitFrontmatter(source);
  const yaml = readYaml(frontmatter?.text ?? "");
  if (!yaml) {
    if (status === undefined || !frontmatter) return source;
    const oldYaml = frontmatter.text;
    let length = 2;
    for (const [run] of oldYaml.matchAll(/~+/g)) length = Math.max(length, run.length);
    const fence = "~".repeat(length + 1);
    return (
      frontmatterFence(stringify({ status })) +
      `
${fence}yaml
${oldYaml}${fence}

${body}`
    );
  }

  if (status !== undefined) yaml.set("status", status);
  if (tags !== undefined) yaml.set("tags", tags);
  const optionalFields: Array<[string, string | number | null | undefined]> = [
    ["quote", quote],
    ["prefix", prefix],
    ["suffix", suffix],
    ["quoteLength", quoteLength],
  ];
  for (const [key, value] of optionalFields) {
    if (value === null) {
      if (yaml.contents !== null) yaml.delete(key);
    } else if (value !== undefined) {
      yaml.set(key, value);
    }
  }
  if (yaml.contents === null) return source;
  const newline =
    frontmatter && source.slice(0, source.indexOf("\n")).endsWith("\r") ? "\r\n" : "\n";
  const fence = frontmatterFence(yaml.toString()).replaceAll("\n", newline);
  const bom = source.startsWith("\uFEFF") ? "\uFEFF" : "";
  return frontmatter ? bom + fence + body : `${fence}\n${body}`;
}

export function generateCommentSlug(body: string, existingSlugs?: Iterable<string>): string {
  const words = plainText(parser.parse(body))
    .normalize("NFKD")
    .replace(/\p{Mark}/gu, "")
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  const base = words?.slice(0, 4).join("-").slice(0, 80).replace(/-$/, "") || "comment";
  if (!existingSlugs) return base;
  const taken = new Set(existingSlugs);
  if (!taken.has(base)) return base;
  for (let index = 1; index < 36 ** 4; index++) {
    const candidate = `${base}-${index.toString(36).padStart(4, "0")}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error(`No free comment slug for ${base}`);
}
