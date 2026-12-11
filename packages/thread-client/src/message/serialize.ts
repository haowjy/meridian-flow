import type {
  ReferenceOccurrence,
  SkillOccurrence,
  SubmittedReference,
  UserMessageBlock,
} from "@meridian/contracts/protocol";
import { type PMNode, UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import { createSentinel, messageDocumentSchema, messageMarkdownCodec } from "./codec";
import { parseReferenceNodeAttrs, referenceOccurrence, skillOccurrence } from "./occurrences";
import type { MessageDoc, MessageMark, ParsedReferenceNode, SerializedMessage } from "./types";

const COMPOSER_MARKS = new Set(["strong", "em", "code", "strike", "link"]);

function longestBacktickRun(value: string): number {
  let max = 0;
  let current = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "`") {
      current += 1;
      if (current > max) max = current;
    } else {
      current = 0;
    }
  }
  return max;
}

function collectRawText(node: MessageDoc): string {
  let out = node.type === "text" && typeof node.text === "string" ? node.text : "";
  for (const child of node.content ?? []) out += collectRawText(child);
  return out;
}

function hasAuthoredContent(node: MessageDoc): boolean {
  if (node.type === "text") return Boolean(node.text && node.text.length > 0);
  if (node.type === "reference" || node.type === "composerSkill") return true;
  if (node.type === "horizontal_rule") return true;
  return (node.content ?? []).some(hasAuthoredContent);
}

function isPlainParagraph(node: MessageDoc | undefined): boolean {
  if (!node || node.type !== "paragraph") return false;
  if (node.attrs?.level != null) return false;
  return typeof node.attrs?.path !== "string" || node.attrs.path.length === 0;
}

function nestingAttrs(attrs: Record<string, unknown> | undefined) {
  if (!attrs) return {};
  return {
    path: typeof attrs.path === "string" ? attrs.path : null,
    kind: typeof attrs.kind === "string" ? attrs.kind : null,
    marker: typeof attrs.marker === "string" ? attrs.marker : null,
    start: typeof attrs.start === "number" ? attrs.start : null,
    loose: typeof attrs.loose === "boolean" ? attrs.loose : null,
  };
}

function cellAttrs(attrs: Record<string, unknown> | undefined) {
  if (!attrs) return {};
  return {
    alignment: typeof attrs.alignment === "string" ? attrs.alignment : null,
    colspan: typeof attrs.colspan === "number" ? attrs.colspan : 1,
    rowspan: typeof attrs.rowspan === "number" ? attrs.rowspan : 1,
    colwidth: Array.isArray(attrs.colwidth) ? attrs.colwidth : null,
  };
}

function toPmMarks(
  schema: ReturnType<typeof messageDocumentSchema>,
  marks: readonly MessageMark[] | undefined,
  options: { allowLink?: boolean } = {},
) {
  if (!marks?.length) return undefined;
  const allowLink = options.allowLink ?? true;
  const out = [];
  for (const mark of marks) {
    if (!COMPOSER_MARKS.has(mark.type)) continue;
    if (mark.type === "link") {
      if (!allowLink) continue;
      const href = mark.attrs?.href;
      if (typeof href !== "string" || href.length === 0) continue;
      const title = typeof mark.attrs?.title === "string" ? mark.attrs.title : null;
      const markType = schema.marks.link;
      if (markType) out.push(markType.create({ href, title }));
      continue;
    }
    const markType = schema.marks[mark.type];
    if (markType) out.push(markType.create());
  }
  return out.length > 0 ? out : undefined;
}

export function serializeMessageDoc(
  doc: MessageDoc,
  options: { onReference?: (reference: ParsedReferenceNode) => void } = {},
): SerializedMessage {
  const schema = messageDocumentSchema();
  const codec = messageMarkdownCodec();
  const sentinel = createSentinel(collectRawText(doc));

  const blocks: UserMessageBlock[] = [];
  const occurrences: (ReferenceOccurrence | SkillOccurrence)[] = [];
  const references = new Map<string, SubmittedReference>();
  const activatedSkillSlugs: string[] = [];
  const seenSkillSlugs = new Set<string>();
  let text = "";

  const emitText = (value: string) => {
    if (!value) return;
    text += value;
    const last = blocks.at(-1);
    if (last?.type === "text") last.text += value;
    else blocks.push({ type: "text", text: value });
  };

  const convertInlines = (nodes: readonly MessageDoc[]): PMNode[] => {
    const out: PMNode[] = [];
    for (const node of nodes) {
      if (node.type === "text") {
        if (typeof node.text === "string" && node.text.length > 0) {
          out.push(schema.text(node.text, toPmMarks(schema, node.marks)));
        }
        continue;
      }
      if (node.type === "hard_break") {
        // Chat messages treat Shift+Enter as a plain newline rather than a Markdown `\` break,
        // so passing `\n` in text lets the codec escape line-start syntax and trailing `\`.
        out.push(schema.text("\n", toPmMarks(schema, node.marks)));
        continue;
      }
      if (node.type === "composerSkill") {
        const slug = node.attrs?.slug;
        if (typeof slug === "string" && slug) {
          if (!seenSkillSlugs.has(slug)) {
            seenSkillSlugs.add(slug);
            activatedSkillSlugs.push(slug);
          }
          const occurrence = skillOccurrence({
            slug,
            name: typeof node.attrs?.name === "string" ? node.attrs.name : "",
            description: typeof node.attrs?.description === "string" ? node.attrs.description : "",
          });
          const id = occurrences.length;
          occurrences.push(occurrence);
          // Leading `/` lets the codec escape a preceding `\` as `\\`, matching `/slug` on the wire.
          out.push(schema.text(`/${sentinel.format(id)}`, toPmMarks(schema, node.marks)));
        }
        continue;
      }
      if (node.type === "reference") {
        const value = parseReferenceNodeAttrs(node.attrs);
        if (!value) continue;
        options.onReference?.(value);
        const occurrence = referenceOccurrence(value);
        const id = occurrences.length;
        occurrences.push(occurrence);
        if (value.kind === "folder") {
          const key = `folder:${value.folderId}\0${value.uri}`;
          references.set(key, { kind: "folder", folderId: value.folderId, uri: value.uri });
        } else {
          const key = `document:${value.documentId}\0${value.uri}`;
          if (!references.has(key)) {
            references.set(key, { kind: "document", documentId: value.documentId, uri: value.uri });
          }
        }
        const marks = toPmMarks(schema, node.marks, { allowLink: false });
        if (marks?.some((mark) => mark.type.name === "code")) {
          const backticks = "`".repeat(longestBacktickRun(occurrence.text));
          out.push(schema.text(`\uE000${sentinel.tag}:${id}${backticks}\uE001`, marks));
        } else {
          const token = sentinel.format(id);
          // Using a `reference` node lets the codec see `[...](...)` boundaries and escape
          // adjacent `\`, `!`, `*`, `_`, `[` the same way it does around document links.
          out.push(
            schema.node(
              "reference",
              { href: token, ref: null, title: null, label: token },
              undefined,
              marks,
            ),
          );
        }
        continue;
      }
      if (node.content?.length) out.push(...convertInlines(node.content));
    }
    return out;
  };

  const convertBlock = (node: MessageDoc): PMNode | null => {
    if (node.type === "horizontal_rule") {
      return schema.node("horizontal_rule", nestingAttrs(node.attrs));
    }
    if (node.type === "code_block") {
      const body = (node.content ?? []).map((child) => child.text ?? "").join("");
      if (!body) return null;
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : null;
      return schema.node("code_block", { ...nestingAttrs(node.attrs), language }, [
        schema.text(body),
      ]);
    }
    if (node.type === "paragraph") {
      const rawLevel = typeof node.attrs?.level === "number" ? node.attrs.level : null;
      const level = rawLevel !== null ? Math.max(1, Math.min(6, Math.round(rawLevel))) : null;
      const inlines = convertInlines(node.content ?? []);
      if (level !== null && inlines.length === 0) return null;
      return schema.node(
        "paragraph",
        { ...nestingAttrs(node.attrs), level },
        inlines.length > 0 ? inlines : undefined,
      );
    }
    if (node.type === "table") {
      const rows = (node.content ?? [])
        .filter((row) => row.type === "table_row")
        .map((row) => {
          const cells = (row.content ?? [])
            .filter((cell) => cell.type === "table_header" || cell.type === "table_cell")
            .map((cell) => {
              const cellBlocks = (cell.content ?? [])
                .map(convertBlock)
                .filter((block): block is PMNode => block !== null);
              return schema.node(
                cell.type as "table_header" | "table_cell",
                cellAttrs(cell.attrs),
                cellBlocks.length > 0 ? cellBlocks : [schema.node("paragraph")],
              );
            });
          return cells.length > 0 ? schema.node("table_row", undefined, cells) : null;
        })
        .filter((row): row is PMNode => row !== null);
      return rows.length > 0 ? schema.node("table", nestingAttrs(node.attrs), rows) : null;
    }
    const inlines = convertInlines([node]);
    return inlines.length > 0 ? schema.node("paragraph", undefined, inlines) : null;
  };

  const keptRawChildren: MessageDoc[] = [];
  const pmBlocks: PMNode[] = [];
  for (const child of doc.content ?? []) {
    if (!isPlainParagraph(child) && !hasAuthoredContent(child)) continue;
    const converted = convertBlock(child);
    if (!converted) continue;
    keptRawChildren.push(child);
    pmBlocks.push(converted);
  }

  if (pmBlocks.length === 0) {
    return { text: "", blocks: [], references: [], activatedSkillSlugs: [] };
  }

  const serialized = codec.serializeBlocks(pmBlocks, UNSCOPED_DOCUMENT_LINKS);
  let rawMarkdown = "";
  serialized.forEach((entry, index) => {
    if (index > 0) {
      const bothPlainParagraphs =
        isPlainParagraph(keptRawChildren[index - 1]) && isPlainParagraph(keptRawChildren[index]);
      rawMarkdown += bothPlainParagraphs ? "\n" : entry.gap;
    }
    rawMarkdown += entry.body;
  });

  const occurrenceRe = new RegExp(
    `\\[\uE000${sentinel.tag}:(\\d+)\uE001\\]\\(\uE000${sentinel.tag}:\\1\uE001\\)|\\/\uE000${sentinel.tag}:(\\d+)\uE001|\uE000${sentinel.tag}:(\\d+)\`*\uE001`,
    "g",
  );
  let cursor = 0;
  for (const match of rawMarkdown.matchAll(occurrenceRe)) {
    const index = match.index;
    if (index > cursor) emitText(rawMarkdown.slice(cursor, index));
    const id = Number(match[1] ?? match[2] ?? match[3]);
    const occurrence = occurrences[id];
    if (occurrence) {
      blocks.push(occurrence);
      text += occurrence.text;
    }
    cursor = index + match[0].length;
  }
  if (cursor < rawMarkdown.length) emitText(rawMarkdown.slice(cursor));

  return { text, blocks, references: [...references.values()], activatedSkillSlugs };
}
