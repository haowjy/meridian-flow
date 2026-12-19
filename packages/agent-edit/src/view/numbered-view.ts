import type { DocumentProjection } from "../model/types.js";
import {
  headingSlugs,
  normalizeRequestedSlug,
  sectionEndIndex,
  sectionNotFoundMessage,
} from "../resolver/heading-sections.js";
import type { DocumentNumbering, DocumentView, PositionalScope } from "./document-view.js";
import { changeBody, grepExcerpt, truncateWords } from "./view-text.js";

const AROUND_RADIUS = 3;
const NUMBER_OR_RANGE = "Paragraph number or inclusive [first, last].";

const numbering: DocumentNumbering = {
  labels: (ids) => new Map(ids.map((id, index) => [id, String(index + 1)])),
  resolve(ids, { in: selector, around, headingOnly, clampRangeEnd }) {
    if (
      headingOnly !== undefined ||
      (around === undefined &&
        (selector === undefined || (typeof selector === "string" && selector.startsWith("#"))))
    )
      return undefined;
    const input = around ?? selector;
    const range =
      typeof input === "string" ? /^(\d+)\s*(?:\.\.|-)\s*(\d+)$/.exec(input.trim()) : null;
    const endpoints = range ? range.slice(1) : Array.isArray(input) ? input : null;
    const length = ids.length;
    const notFound = (value: unknown): PositionalScope => ({
      ok: false,
      code: "not_found",
      message: `Paragraph "${String(value)}" was not found.`,
    });
    if (endpoints && (around !== undefined || endpoints.length !== 2)) return notFound(input);
    const first = position(endpoints ? endpoints[0] : input);
    if (first === undefined || first < 1 || first > length)
      return notFound(endpoints ? endpoints[0] : input);
    if (around !== undefined) {
      return {
        ok: true,
        kind: "around",
        centerId: ids[first - 1],
        blockIds: ids.slice(Math.max(0, first - 1 - AROUND_RADIUS), first + AROUND_RADIUS),
      };
    }
    if (!endpoints) return { ok: true, kind: "block", blockIds: [ids[first - 1]] };
    const last = position(endpoints[1]);
    if (last === undefined || (!clampRangeEnd && last > length)) return notFound(endpoints[1]);
    if (last < first)
      return { ok: false, code: "invalid_write", message: "Range start comes after range end." };
    return { ok: true, kind: "range", blockIds: ids.slice(first - 1, Math.min(last, length)) };
  },
};

function position(input: unknown): number | undefined {
  const n = typeof input === "string" && /^\d+$/.test(input.trim()) ? Number(input) : input;
  return typeof n === "number" && Number.isSafeInteger(n) ? n : undefined;
}

function headings(projected: DocumentProjection) {
  const entries = projected.flatMap(({ ref }, index) =>
    ref.headingLevel() === undefined ? [] : [{ ref, index }],
  );
  const slugs = headingSlugs(entries.map(({ ref }) => ref.text()));
  return entries.map((entry, index) => ({ ...entry, slug: slugs[index] }));
}

export const numberedView: DocumentView = {
  name: "numbered",
  descriptions: {
    read: 'Read numbered paragraphs. Long reads return ~10,000-token pages ending at a paragraph boundary; continue with in: [start, end] or jump by heading with format: "outline".',
    edit: 'Batch edits to one document. Replace oldText with newText ("" deletes) or insert with position. Merges concurrent edits, echoes changed paragraphs with neighbors, and lists paragraph numbers others changed since you last read — no need to re-read before editing.',
    readPath: "Document path; #heading-slug selects a section.",
    editPath: "Document path; #heading-slug selects a section.",
    readIn: NUMBER_OR_RANGE,
    readAround: "Center on this paragraph number.",
    readFormat: "outline: headings. edits: edit handles. changes: draft diff.",
    editIn: `${NUMBER_OR_RANGE} Narrows oldText or anchors a block insert.`,
    editAround: "Search near this paragraph number. Needs oldText.",
    oldText: "Quote the text to edit. Omit for a block insert or whole section.",
    copyPath: "Source path; #heading-slug selects a section.",
    copyIn: NUMBER_OR_RANGE,
    copyFrom: "Copy paragraphs instead of newText. Needs position.",
    grepOutputMode:
      "content: numbered passages. files_with_matches: paths. count: paths with counts.",
    pagingExamples: [
      '{"path":"manuscript/Chapter 2.md","in":14}',
      '{"path":"manuscript/Chapter 3.md","in":[40,95]}',
    ],
  },
  numbering,
  resolve(projected, { in: selector, headingOnly }) {
    const blocks = projected.map(({ ref }) => ref);
    const fragment = headingOnly ?? (typeof selector === "string" ? selector.slice(1) : undefined);
    if (fragment === undefined) {
      return {
        ok: true,
        scope: { kind: "document", blocks, startIndex: 0, endIndex: blocks.length - 1 },
      };
    }
    const slug = normalizeRequestedSlug(fragment);
    const found = headings(projected).find((heading) => heading.slug === slug);
    if (!found) return { ok: false, code: "not_found", message: sectionNotFoundMessage(fragment) };
    const endIndex = sectionEndIndex(blocks.length, found.index, (index) =>
      blocks[index].headingLevel(),
    );
    return {
      ok: true,
      scope: {
        kind: "section",
        blocks: blocks.slice(found.index, endIndex + 1),
        startIndex: found.index,
        endIndex,
        heading: found.ref,
        headingLevel: found.ref.headingLevel(),
      },
    };
  },
  cleanQuoted(text) {
    const lines: string[] = [];
    for (const line of text.split("\n")) {
      const match = /^[ \t]*\d+(?::(?: |$)|\||→[ \t]?)(.*)$/.exec(line);
      if (!match) lines.push(line);
      else {
        if (lines.length && lines.at(-1) !== "") lines.push("");
        if (match[1]) lines.push(match[1]);
      }
    }
    return lines.join("\n");
  },
  labelList: collapseNumericRanges,
  outlineSections: (projected) => new Map(headings(projected).map(({ ref, slug }) => [ref, slug])),
  contextBody: truncateWords,
  grepExcerpt,
  blockLine(label, body, outline) {
    const line = body.includes("\n")
      ? `${label}:\n${body}`
      : body
        ? `${label}: ${body}`
        : `${label}:`;
    return outline?.section ? `${line}  #${outline.section}` : line;
  },
  changeLine(label, was, now, moved) {
    const body = changeBody(was, now, moved);
    return label === undefined
      ? body
      : numberedView.blockLine(now === undefined ? `was ${label}` : label, body);
  },
};

function collapseNumericRanges(labels: readonly string[]): string {
  const numbers = [...new Set(labels.map(Number))].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let index = 0; index < numbers.length; index++) {
    const start = numbers[index];
    while (numbers[index + 1] === numbers[index] + 1) index++;
    parts.push(start === numbers[index] ? String(start) : `${start}-${numbers[index]}`);
  }
  const more = parts.length - 6;
  return parts.slice(0, 6).join(", ") + (more > 0 ? ` (+${more} more)` : "");
}
