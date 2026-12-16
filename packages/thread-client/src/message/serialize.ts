import {
  FOLDED_SUMMARY_MAX_LENGTH,
  type FoldedOccurrence,
  type ReferenceOccurrence,
  type SkillOccurrence,
  type SubmittedReference,
  type UserMessageBlock,
} from "@meridian/contracts/protocol";
import { type MarkupCodec, type PMNode, UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import { formatMarkdownLink } from "@meridian/markup/links";
import {
  COMPOSER_MARKS,
  createSentinel,
  messageDocumentSchema,
  messageMarkdownCodec,
  type Sentinel,
} from "./codec";
import {
  foldedOccurrence,
  parseReferenceNodeAttrs,
  referenceHtmlSpelling,
  referenceOccurrence,
  referencePipeSpelling,
  skillOccurrence,
} from "./occurrences";
import type { MessageDoc, MessageMark, ParsedReferenceNode, SerializedMessage } from "./types";

function collectRawText(node: MessageDoc): string {
  let out = node.type === "text" && typeof node.text === "string" ? node.text : "";
  for (const child of node.content ?? []) out += collectRawText(child);
  return out;
}

function hasAuthoredContent(node: MessageDoc): boolean {
  if (node.type === "text") return Boolean(node.text && node.text.length > 0);
  if (
    node.type === "reference" ||
    node.type === "composerSkill" ||
    node.type === "composerFolded"
  ) {
    return true;
  }
  if (node.type === "horizontal_rule") return true;
  if (node.type === "image")
    return typeof node.attrs?.src === "string" && node.attrs.src.length > 0;
  return (node.content ?? []).some(hasAuthoredContent);
}

function splitInlineLines(nodes: readonly MessageDoc[]): MessageDoc[][] {
  const lines: MessageDoc[][] = [[]];
  for (const node of nodes) {
    if (node.type === "hard_break") {
      lines.push([]);
      continue;
    }
    if (node.type === "text" && typeof node.text === "string" && node.text.includes("\n")) {
      const parts = node.text.split("\n");
      parts.forEach((part, index) => {
        if (index > 0) lines.push([]);
        if (part.length > 0) lines[lines.length - 1]?.push({ ...node, text: part });
      });
      continue;
    }
    lines[lines.length - 1]?.push(node);
  }
  return lines;
}

function splitParagraphGroups(nodes: readonly MessageDoc[]): MessageDoc[][] {
  const lines = splitInlineLines(nodes);
  const groups: MessageDoc[][] = [];
  let current: MessageDoc[] = [];
  for (const line of lines) {
    if (line.every((node) => node.type === "text" && !node.text?.trim())) {
      if (current.length > 0) {
        groups.push(current);
        current = [];
      }
      continue;
    }
    if (current.length > 0) current.push({ type: "hard_break" });
    current.push(...line);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function normalizeMarks(
  marks: readonly MessageMark[] | undefined,
  options: { allowLink?: boolean; allowCode?: boolean } = {},
): MessageMark[] | undefined {
  if (!marks?.length) return undefined;
  const allowLink = options.allowLink ?? true;
  const allowCode = options.allowCode ?? true;
  const out: MessageMark[] = [];
  for (const mark of marks) {
    if (!COMPOSER_MARKS.has(mark.type)) continue;
    if (mark.type === "code" && !allowCode) continue;
    if (mark.type === "link") {
      if (!allowLink) continue;
      const href = mark.attrs?.href;
      if (typeof href !== "string" || href.length === 0) continue;
      const title = typeof mark.attrs?.title === "string" ? mark.attrs.title : null;
      out.push({ type: "link", attrs: { href, title } });
      continue;
    }
    out.push({ type: mark.type });
  }
  return out.length > 0 ? out : undefined;
}

function isTableDelimiterLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false;
  const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split("|");
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function plainParagraphSource(block: PMNode): string | null {
  if (block.type.name !== "paragraph") return null;
  if (
    block.attrs.level != null ||
    block.attrs.path != null ||
    block.attrs.marker != null ||
    block.attrs.align != null
  ) {
    return null;
  }
  let text = "";
  let valid = true;
  block.forEach((child) => {
    if (!valid) return;
    if (child.isText) {
      if (child.marks.length > 0) {
        valid = false;
        return;
      }
      text += child.text ?? "";
      return;
    }
    if (child.type.name === "reference" && child.marks.length === 0) {
      const href = typeof child.attrs.href === "string" ? child.attrs.href : "";
      const label = typeof child.attrs.label === "string" ? child.attrs.label : href;
      if (!href) {
        valid = false;
        return;
      }
      // A pipe in a link would split the row into extra cells.
      text += formatMarkdownLink(label, href).replaceAll("|", "\\|");
      return;
    }
    valid = false;
  });
  return valid && text.length > 0 ? text : null;
}

function markTableReferences(
  node: PMNode,
  sentinel: Sentinel,
  occurrenceMeta: Map<number, { reference: ParsedReferenceNode; inTable: boolean }>,
): void {
  if (node.type.name !== "table") return;
  node.descendants((child) => {
    if (child.type.name !== "reference") return;
    const href = typeof child.attrs.href === "string" ? child.attrs.href : "";
    sentinel.re.lastIndex = 0;
    const match = sentinel.re.exec(href);
    if (!match) return;
    const meta = occurrenceMeta.get(Number(match[1]));
    if (meta) meta.inTable = true;
  });
}

function promoteTypedPipeTables(
  pmBlocks: readonly PMNode[],
  codec: MarkupCodec,
  sentinel: Sentinel,
  occurrenceMeta: Map<number, { reference: ParsedReferenceNode; inTable: boolean }>,
): PMNode[] {
  const sources = pmBlocks.map(plainParagraphSource);
  const out: PMNode[] = [];
  let i = 0;

  while (i < pmBlocks.length) {
    const first = sources[i];
    const second = sources[i + 1];

    // Multi-paragraph typed table (e.g. Shift+Enter rows in the composer).
    if (
      first !== null &&
      first !== undefined &&
      !first.includes("\n") &&
      first.includes("|") &&
      second !== null &&
      second !== undefined &&
      !second.includes("\n") &&
      isTableDelimiterLine(second)
    ) {
      const lines = [first, second];
      let end = i + 2;
      while (end < pmBlocks.length) {
        const next = sources[end];
        if (next === null || next === undefined || next.includes("\n") || !next.includes("|")) {
          break;
        }
        lines.push(next);
        end += 1;
      }
      const parsed = codec.parse(lines.join("\n")).blocks;
      if (parsed.length === 1 && parsed[0]?.type.name === "table") {
        markTableReferences(parsed[0], sentinel, occurrenceMeta);
        out.push(parsed[0]);
        i = end;
        continue;
      }
    }

    // Single-paragraph typed table with soft line breaks (`\n`).
    if (first?.includes("\n")) {
      const lines = first.split("\n");
      const hasTableHeader = lines.some(
        (line, idx) =>
          idx > 0 && isTableDelimiterLine(line) && (lines[idx - 1]?.includes("|") ?? false),
      );
      if (hasTableHeader) {
        const parsed = codec.parse(first).blocks;
        if (parsed.some((block) => block.type.name === "table")) {
          for (const block of parsed) markTableReferences(block, sentinel, occurrenceMeta);
          out.push(...parsed);
          i += 1;
          continue;
        }
      }
    }

    const block = pmBlocks[i];
    if (block) out.push(block);
    i += 1;
  }

  return out;
}

export function serializeMessageDoc(
  doc: MessageDoc,
  options: { onReference?: (reference: ParsedReferenceNode) => void } = {},
): SerializedMessage {
  const schema = messageDocumentSchema();
  const codec = messageMarkdownCodec();
  const sentinel = createSentinel(collectRawText(doc));

  const blocks: UserMessageBlock[] = [];
  const occurrences: (ReferenceOccurrence | SkillOccurrence | FoldedOccurrence)[] = [];
  const occurrenceMeta = new Map<number, { reference: ParsedReferenceNode; inTable: boolean }>();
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

  const prepareInlines = (
    nodes: readonly MessageDoc[],
    inHeading: boolean,
    inTable: boolean,
  ): MessageDoc[] => {
    const out: MessageDoc[] = [];
    for (const node of nodes) {
      if (node.type === "text") {
        if (typeof node.text === "string" && node.text.length > 0) {
          const marks = normalizeMarks(node.marks);
          out.push(
            marks ? { type: "text", text: node.text, marks } : { type: "text", text: node.text },
          );
        }
        continue;
      }
      if (node.type === "hard_break") {
        const marks = normalizeMarks(node.marks);
        // Inside a heading, keep `hard_break` so the codec emits `<br/>` inside an ATX heading
        // rather than a setext underline. In paragraphs, `\n` lets the codec escape line-start
        // syntax and trailing `\` without emitting `\` hard breaks.
        if (inHeading) {
          out.push(marks ? { type: "hard_break", marks } : { type: "hard_break" });
        } else {
          out.push(marks ? { type: "text", text: "\n", marks } : { type: "text", text: "\n" });
        }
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
          const marks = normalizeMarks(node.marks);
          const placeholder = sentinel.formatSkill(id);
          out.push(
            marks
              ? { type: "text", text: placeholder, marks }
              : { type: "text", text: placeholder },
          );
        }
        continue;
      }
      if (node.type === "composerFolded") {
        const rawSummary = node.attrs?.summary;
        const foldedText = node.attrs?.text;
        if (
          typeof rawSummary === "string" &&
          rawSummary.trim().length > 0 &&
          typeof foldedText === "string" &&
          foldedText.trim().length > 0
        ) {
          const summary =
            rawSummary.length > FOLDED_SUMMARY_MAX_LENGTH
              ? rawSummary.slice(0, FOLDED_SUMMARY_MAX_LENGTH)
              : rawSummary;
          const occurrence = foldedOccurrence({ summary, text: foldedText });
          const id = occurrences.length;
          occurrences.push(occurrence);
          out.push({ type: "text", text: sentinel.format(id) });
        }
        continue;
      }
      if (node.type === "image") {
        const src = typeof node.attrs?.src === "string" ? node.attrs.src : "";
        if (!src) continue;
        const alt = typeof node.attrs?.alt === "string" ? node.attrs.alt : null;
        const title = typeof node.attrs?.title === "string" ? node.attrs.title : null;
        const width =
          typeof node.attrs?.width === "number" && Number.isFinite(node.attrs.width)
            ? node.attrs.width
            : null;
        out.push({ type: "image", attrs: { src, alt, title, width } });
        continue;
      }
      if (node.type === "reference") {
        const value = parseReferenceNodeAttrs(node.attrs);
        const marks = normalizeMarks(node.marks, { allowLink: false, allowCode: false });
        if (!value) {
          const href = typeof node.attrs?.href === "string" ? node.attrs.href : "";
          const label = typeof node.attrs?.label === "string" ? node.attrs.label : "";
          if (href) {
            const title = typeof node.attrs?.title === "string" ? node.attrs.title : null;
            out.push({
              type: "reference",
              attrs: { href, ref: null, title, label: label || href },
              ...(marks ? { marks } : {}),
            });
          } else if (label) {
            out.push(marks ? { type: "text", text: label, marks } : { type: "text", text: label });
          }
          continue;
        }
        options.onReference?.(value);
        const occurrence = referenceOccurrence(value);
        const id = occurrences.length;
        occurrences.push(occurrence);
        occurrenceMeta.set(id, { reference: value, inTable });
        if (value.kind === "folder") {
          const key = `folder:${value.folderId}\0${value.uri}`;
          references.set(key, { kind: "folder", folderId: value.folderId, uri: value.uri });
        } else {
          const key = `document:${value.documentId}\0${value.uri}`;
          if (!references.has(key)) {
            references.set(key, { kind: "document", documentId: value.documentId, uri: value.uri });
          }
        }
        const token = sentinel.format(id);
        // Using a `reference` node lets the codec see `[...](...)` boundaries and escape
        // adjacent `\`, `!`, `*`, `_`, `[` the same way it does around document links.
        out.push({
          type: "reference",
          attrs: { href: token, ref: null, title: null, label: token },
          ...(marks ? { marks } : {}),
        });
        continue;
      }
      if (node.content?.length) out.push(...prepareInlines(node.content, inHeading, inTable));
    }
    return out;
  };

  const prepareBlocks = (node: MessageDoc, inTable = false): PMNode[] => {
    if (node.type === "horizontal_rule") {
      return [
        schema.nodeFromJSON({
          type: "horizontal_rule",
          ...(node.attrs ? { attrs: node.attrs } : {}),
        }),
      ];
    }
    if (node.type === "code_block") {
      const body = (node.content ?? []).map((child) => child.text ?? "").join("");
      if (!body) return [];
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : null;
      return [
        schema.nodeFromJSON({
          type: "code_block",
          attrs: { ...node.attrs, language },
          content: [{ type: "text", text: body }],
        }),
      ];
    }
    if (node.type === "paragraph") {
      const rawLevel = typeof node.attrs?.level === "number" ? node.attrs.level : null;
      const level = rawLevel !== null ? Math.max(1, Math.min(6, Math.round(rawLevel))) : null;
      if (level !== null) {
        const content = prepareInlines(node.content ?? [], true, inTable);
        if (content.length === 0) return [];
        return [
          schema.nodeFromJSON({
            type: "paragraph",
            attrs: { ...node.attrs, level },
            content,
          }),
        ];
      }
      // Split on blank-line break runs so consecutive or edge breaks serialize as real
      // paragraph/continuation breaks instead of `&#xA;` entities inside one paragraph.
      const groups = splitParagraphGroups(node.content ?? []);
      if (groups.length === 0) return [];
      const continuationPath =
        typeof node.attrs?.path === "string" ? node.attrs.path.replace(/!/g, "") : node.attrs?.path;
      return groups.map((group, index) => {
        const content = prepareInlines(group, false, inTable);
        const attrs =
          index === 0
            ? { ...node.attrs, level: null }
            : { ...node.attrs, level: null, path: continuationPath, marker: null, start: null };
        return schema.nodeFromJSON({
          type: "paragraph",
          attrs,
          ...(content.length > 0 ? { content } : {}),
        });
      });
    }
    if (node.type === "table") {
      const rows: PMNode[] = [];
      for (const row of node.content ?? []) {
        if (row.type !== "table_row") continue;
        const cells: PMNode[] = [];
        for (const cell of row.content ?? []) {
          if (cell.type !== "table_header" && cell.type !== "table_cell") continue;
          const cellBlocks: PMNode[] = [];
          for (const block of cell.content ?? []) {
            cellBlocks.push(...prepareBlocks(block, true));
          }
          cells.push(
            schema.node(
              cell.type,
              cell.attrs ?? null,
              cellBlocks.length > 0 ? cellBlocks : [schema.node("paragraph")],
            ),
          );
        }
        if (cells.length > 0) rows.push(schema.node("table_row", row.attrs ?? null, cells));
      }
      if (rows.length === 0) return [];
      return [schema.node("table", node.attrs ?? null, rows)];
    }
    const content = prepareInlines([node], false, inTable);
    return content.length > 0 ? [schema.nodeFromJSON({ type: "paragraph", content })] : [];
  };

  const pmBlocks: PMNode[] = [];
  for (const child of doc.content ?? []) {
    if (!hasAuthoredContent(child)) continue;
    pmBlocks.push(...prepareBlocks(child));
  }

  if (pmBlocks.length === 0) {
    return { text: "", blocks: [], references: [], activatedSkillSlugs: [] };
  }

  const normalizedBlocks = promoteTypedPipeTables(pmBlocks, codec, sentinel, occurrenceMeta);
  const serialized = codec.serializeBlocks(normalizedBlocks, UNSCOPED_DOCUMENT_LINKS);
  const rawMarkdown = serialized.map((entry) => entry.gap + entry.body).join("");

  let cursor = 0;
  for (const match of rawMarkdown.matchAll(sentinel.occurrenceRe)) {
    const index = match.index;
    if (index > cursor) emitText(rawMarkdown.slice(cursor, index));
    const isHtmlLink = match[3] !== undefined;
    const id = Number(match[1] ?? match[2] ?? match[3]);
    const occurrence = occurrences[id];
    if (occurrence) {
      const meta = occurrenceMeta.get(id);
      if (meta && occurrence.type === "reference" && isHtmlLink) {
        const htmlText = referenceHtmlSpelling(meta.reference);
        blocks.push({ ...occurrence, text: htmlText });
        text += htmlText;
      } else if (meta && occurrence.type === "reference" && meta.inTable) {
        const pipeText = referencePipeSpelling(meta.reference);
        blocks.push({ ...occurrence, text: pipeText });
        text += pipeText;
      } else {
        blocks.push(occurrence);
        text += occurrence.text;
      }
    }
    cursor = index + match[0].length;
  }
  if (cursor < rawMarkdown.length) emitText(rawMarkdown.slice(cursor));

  return { text, blocks, references: [...references.values()], activatedSkillSlugs };
}
