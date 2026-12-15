import {
  FOLDED_SUMMARY_MAX_LENGTH,
  type FoldedOccurrence,
  type ReferenceOccurrence,
  type SkillOccurrence,
  type SubmittedReference,
  type UserMessageBlock,
} from "@meridian/contracts/protocol";
import { type PMNode, UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import {
  COMPOSER_MARKS,
  createSentinel,
  isPlainParagraph,
  messageDocumentSchema,
  messageMarkdownCodec,
} from "./codec";
import {
  foldedOccurrence,
  parseReferenceNodeAttrs,
  referenceOccurrence,
  skillOccurrence,
} from "./occurrences";
import type { MessageDoc, MessageMark, ParsedReferenceNode, SerializedMessage } from "./types";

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
  if (
    node.type === "reference" ||
    node.type === "composerSkill" ||
    node.type === "composerFolded"
  ) {
    return true;
  }
  if (node.type === "horizontal_rule") return true;
  return (node.content ?? []).some(hasAuthoredContent);
}

function normalizeMarks(
  marks: readonly MessageMark[] | undefined,
  options: { allowLink?: boolean } = {},
): MessageMark[] | undefined {
  if (!marks?.length) return undefined;
  const allowLink = options.allowLink ?? true;
  const out: MessageMark[] = [];
  for (const mark of marks) {
    if (!COMPOSER_MARKS.has(mark.type)) continue;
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

export function serializeMessageDoc(
  doc: MessageDoc,
  options: { onReference?: (reference: ParsedReferenceNode) => void } = {},
): SerializedMessage {
  const schema = messageDocumentSchema();
  const codec = messageMarkdownCodec();
  const sentinel = createSentinel(collectRawText(doc));

  const blocks: UserMessageBlock[] = [];
  const occurrences: (ReferenceOccurrence | SkillOccurrence | FoldedOccurrence)[] = [];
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

  const prepareInlines = (nodes: readonly MessageDoc[], inHeading: boolean): MessageDoc[] => {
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
        const marks = normalizeMarks(node.marks, { allowLink: false });
        if (marks?.some((mark) => mark.type === "code")) {
          out.push({
            type: "text",
            text: sentinel.formatCodePill(id, longestBacktickRun(occurrence.text)),
            marks,
          });
        } else {
          const token = sentinel.format(id);
          // Using a `reference` node lets the codec see `[...](...)` boundaries and escape
          // adjacent `\`, `!`, `*`, `_`, `[` the same way it does around document links.
          out.push({
            type: "reference",
            attrs: { href: token, ref: null, title: null, label: token },
            ...(marks ? { marks } : {}),
          });
        }
        continue;
      }
      if (node.content?.length) out.push(...prepareInlines(node.content, inHeading));
    }
    return out;
  };

  const prepareBlock = (node: MessageDoc): PMNode | null => {
    if (node.type === "horizontal_rule") {
      return schema.nodeFromJSON({
        type: "horizontal_rule",
        ...(node.attrs ? { attrs: node.attrs } : {}),
      });
    }
    if (node.type === "code_block") {
      const body = (node.content ?? []).map((child) => child.text ?? "").join("");
      if (!body) return null;
      const language = typeof node.attrs?.language === "string" ? node.attrs.language : null;
      return schema.nodeFromJSON({
        type: "code_block",
        attrs: { ...node.attrs, language },
        content: [{ type: "text", text: body }],
      });
    }
    if (node.type === "paragraph") {
      const rawLevel = typeof node.attrs?.level === "number" ? node.attrs.level : null;
      const level = rawLevel !== null ? Math.max(1, Math.min(6, Math.round(rawLevel))) : null;
      const content = prepareInlines(node.content ?? [], level !== null);
      if (level !== null && content.length === 0) return null;
      return schema.nodeFromJSON({
        type: "paragraph",
        attrs: { ...node.attrs, level },
        ...(content.length > 0 ? { content } : {}),
      });
    }
    const content = prepareInlines([node], false);
    return content.length > 0 ? schema.nodeFromJSON({ type: "paragraph", content }) : null;
  };

  const keptRawChildren: MessageDoc[] = [];
  const pmBlocks: PMNode[] = [];
  for (const child of doc.content ?? []) {
    if (!isPlainParagraph(child) && !hasAuthoredContent(child)) continue;
    const converted = prepareBlock(child);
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

  let cursor = 0;
  for (const match of rawMarkdown.matchAll(sentinel.occurrenceRe)) {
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
