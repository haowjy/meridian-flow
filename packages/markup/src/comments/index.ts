import { isMap, isScalar, isSeq, parseDocument, stringify } from "yaml";
import { splitFrontmatter } from "../frontmatter.js";
import { markdownParser } from "../markdown-parse.js";
import type { MarkupCodec, ParsedContent } from "../types.js";

export type CommentFrontmatter = {
  status: "open" | "resolved";
  author: string;
  authorUserId?: string;
  authorThreadId?: string;
  created: string;
  about?: string;
  tags: string[];
};

export type CommentReply = Pick<
  CommentFrontmatter,
  "author" | "authorUserId" | "authorThreadId" | "created"
> & {
  body: string;
};
export type CommentThread = CommentFrontmatter & { body: string; replies: CommentReply[] };
export type ParsedComment = CommentThread & { preview: string; replyCount: number };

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

function readFrontmatter(text: string): CommentFrontmatter {
  const yaml = readYaml(text);
  const tags = yaml?.get("tags", true);
  const authorUserId = scalarText(yaml?.get("authorUserId", true));
  const authorThreadId = scalarText(yaml?.get("authorThreadId", true));
  const about = scalarText(yaml?.get("about", true));
  return {
    status: yaml?.get("status") === "resolved" ? "resolved" : "open",
    author: scalarText(yaml?.get("author", true)) ?? "",
    ...(authorUserId ? { authorUserId } : {}),
    ...(authorThreadId ? { authorThreadId } : {}),
    created: scalarText(yaml?.get("created", true)) ?? "",
    ...(about ? { about } : {}),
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
  const replies: CommentReply[] = [];
  const opening: string[] = [];
  const text: string[] = [];
  let from = 0;
  for (const block of parser.parse(markdown).children) {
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

export function serializeCommentMarkdown({ body, replies, ...thread }: CommentThread): string {
  const { status, author, authorUserId, authorThreadId, created, about, tags } = thread;
  const yaml = stringify({
    status,
    author,
    ...(authorUserId ? { authorUserId } : {}),
    ...(authorThreadId ? { authorThreadId } : {}),
    created,
    ...(about ? { about } : {}),
    tags,
  });
  const blocks = [trimBlankLines(body), ...replies.map(formatCommentReply)].filter(Boolean);
  return frontmatterFence(yaml) + (blocks.length ? `\n${blocks.join("\n\n")}\n` : "");
}

type FrontmatterPatch = Partial<Pick<CommentFrontmatter, "status" | "tags">> & {
  about?: string | null;
};

export function updateCommentFrontmatter(source: string, patch: FrontmatterPatch): string {
  const { status, about, tags } = patch;
  if (status === undefined && about === undefined && tags === undefined) return source;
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
  if (about === null) {
    if (yaml.contents === null) return source;
    yaml.delete("about");
  } else if (about !== undefined) {
    yaml.set("about", about);
  }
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
