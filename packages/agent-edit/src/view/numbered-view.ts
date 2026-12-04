import { wordDiff } from "../diff/tokens.js";
import type { LoroBlock } from "../model/loro-model.js";
import type { DocumentProjection, ProjectedBlock } from "../model/types.js";
import {
  headingSlugs,
  normalizeRequestedSlug,
  sectionEndIndex,
  sectionNotFoundMessage,
} from "../resolver/heading-sections.js";
import type {
  BlockScope,
  DocumentView,
  DocumentViewDescriptions,
  ScopeFailure,
  ScopeRequest,
  ScopeResult,
  ViewPassage,
} from "./document-view.js";

const AROUND_RADIUS = 3;

export const numberedDescriptions: DocumentViewDescriptions = {
  read: "Read a document or section. Each paragraph is numbered (1: ...). Use in to read a paragraph or [start, end] range, or around to center on a paragraph number.",
  edit: 'Quote oldText to replace it with newText or remove it with newText: "". Batch edits to one document. Use in (paragraph number) to narrow oldText or anchor position: "before"|"after"; use path#heading-slug to replace a whole section.',
  readPath: "Document path, e.g. `manuscript/Chapter 1`. Append `#heading-slug` for one section.",
  editPath: "Document path; append #heading-slug for one section.",
  readIn:
    "1-based paragraph number (e.g. 4) or inclusive [start, end] range (e.g. [4, 20]). Not with `around` or a `#fragment`.",
  readAround: "1-based paragraph number to center the read on. Not with `in` or a `#fragment`.",
  readFormat:
    "outline: headings. edits: your edit handles, newest first. changes: draft changes as CriticMarkup. edits and changes do not take in, around or version.",
  editIn:
    "1-based paragraph number (e.g. 4) to narrow oldText or anchor an insert with position, or [start, end] range to narrow oldText.",
  editAround: "1-based paragraph number to look near. Needs oldText.",
  oldText:
    "Quote the text to replace or remove, across paragraphs if needed. Omit for block inserts or a whole section named in path.",
  copyPath: "Source document path; append #heading-slug for a section.",
  copyIn: "1-based paragraph number or inclusive [start, end] range.",
  copyFrom:
    "Copy paragraphs with position instead of supplying newText. Select source paragraphs with from.in or from.path#heading-slug.",
  grepOutputMode:
    "content (default): matching passages with paragraph numbers. files_with_matches: file paths only. count: file paths with match counts.",
  pagingExamples: [
    '{"path":"manuscript/Chapter 2","in":14}',
    '{"path":"manuscript/Chapter 3","in":[40,95]}',
  ],
};

export const numberedView: DocumentView = {
  name: "numbered",
  descriptions: numberedDescriptions,
  resolve: resolveNumberedScope,
  cleanQuoted: stripNumberPrefixes,
  labels: (projected) => projected.map((_, index) => String(index + 1)),
  labelList: collapseNumericRanges,
  concurrentLabels(current, removed) {
    const map = new Map<string, string>();
    current.forEach(({ key }, index) => map.set(key, String(index + 1)));
    removed.before.forEach(({ key }, index) => {
      if (removed.ids.has(key) && !map.has(key)) map.set(key, String(index + 1));
    });
    return map;
  },
  outlineSections: (projected) => numberedOutlineSections(projected),
  contextBody: truncateWords,
  grepExcerpt,
  blockLine(label, body, outline) {
    const line = body.includes("\n") ? `${label}:\n${body}` : `${label}: ${body}`;
    return outline && outline.section ? `${line}  #${outline.section}` : line;
  },
  changeLine(label, was, now, moved) {
    const body =
      was === undefined
        ? `{++${escaped(now as string)}++}`
        : now === undefined
          ? `{--${escaped(was)}--}`
          : critic(was, now);
    const prefix = moved ? "{>>moved<<}" : "";
    return body.includes("\n") ? `${label}:\n${prefix}${body}` : `${label}: ${prefix}${body}`;
  },
  overwrittenLabel: () => "removed paragraph",
};

export function collapseNumericRanges(labels: readonly string[]): string {
  const nums: number[] = [];
  const other: string[] = [];
  for (const label of labels) {
    const n = Number.parseInt(label, 10);
    if (Number.isInteger(n) && String(n) === label.trim()) nums.push(n);
    else other.push(label);
  }
  const unique = [...new Set(nums)].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < unique.length) {
    const start = unique[i];
    let end = start;
    while (i + 1 < unique.length && unique[i + 1] === end + 1) {
      i++;
      end = unique[i];
    }
    parts.push(start === end ? String(start) : `${start}-${end}`);
    i++;
  }
  parts.push(...other);
  if (parts.length <= 6) return parts.join(", ");
  return `${parts.slice(0, 6).join(", ")} (+${parts.length - 6} more)`;
}

export function resolveNumberedScope(
  projected: readonly ProjectedBlock[],
  request: ScopeRequest,
): ScopeResult {
  const blocks = projected.map((item) => item.ref);
  if (request.headingOnly !== undefined) {
    return resolveHeadingBySlug(blocks, request.headingOnly);
  }
  if (request.around !== undefined) {
    const pos = parsePosition(request.around);
    if (pos === null) return invalid(`Invalid paragraph number "${request.around}"`);
    if (pos < 1 || pos > blocks.length) {
      return notFound(`Paragraph ${pos} was not found`, blocks.length);
    }
    const idx = pos - 1;
    return {
      ok: true,
      scope: scopeFromIndexes(
        "around",
        blocks,
        Math.max(0, idx - AROUND_RADIUS),
        Math.min(blocks.length - 1, idx + AROUND_RADIUS),
      ),
    };
  }
  const input = request.in;
  if (input === undefined) {
    return { ok: true, scope: scopeFromIndexes("document", blocks, 0, blocks.length - 1) };
  }
  if (blocks.length === 0) return notFound("Document has no blocks");

  if (typeof input === "number") {
    if (!Number.isInteger(input) || input < 1 || input > blocks.length) {
      return notFound(`Paragraph ${input} was not found`, blocks.length);
    }
    return { ok: true, scope: scopeFromIndexes("block", blocks, input - 1, input - 1) };
  }
  if (Array.isArray(input)) {
    if (input.length !== 2) return invalid("Range must have exactly two entries");
    const a = parsePosition(input[0]);
    const rawB = parsePosition(input[1]);
    if (a === null || rawB === null) return invalid("Range endpoints must be 1-based paragraph numbers");
    if (a < 1 || a > blocks.length) return notFound(`Paragraph ${a} is out of range`, blocks.length);
    const b = Math.min(rawB, blocks.length);
    if (a > b) return invalid("Range start must not come after range end");
    return { ok: true, scope: scopeFromIndexes("range", blocks, a - 1, b - 1) };
  }
  if (typeof input !== "string" || input.length === 0) {
    return invalid("`in` must be a paragraph number, range, or section slug");
  }
  if (input.startsWith("#")) {
    // `#...` is always a heading slug in numbered view, never a paragraph number (closes B2).
    return resolveHeadingBySlug(blocks, input.slice(1));
  }
  const rangeMatch = /^#?[LP]?(\d+)\s*(?:\.\.|-)\s*#?[LP]?(\d+)?$/i.exec(input.trim());
  if (rangeMatch) {
    const a = Number.parseInt(rangeMatch[1], 10);
    const rawB = rangeMatch[2] ? Number.parseInt(rangeMatch[2], 10) : blocks.length;
    if (a < 1 || a > blocks.length) return notFound(`Paragraph ${a} is out of range`, blocks.length);
    const b = Math.min(rawB, blocks.length);
    if (a > b) return invalid("Range start must not come after range end");
    return { ok: true, scope: scopeFromIndexes("range", blocks, a - 1, b - 1) };
  }
  const single = parsePosition(input);
  if (single !== null) {
    if (single < 1 || single > blocks.length) {
      return notFound(`Paragraph ${single} was not found`, blocks.length);
    }
    return { ok: true, scope: scopeFromIndexes("block", blocks, single - 1, single - 1) };
  }
  return notFound(`Paragraph "${input}" was not found`, blocks.length);
}

function parsePosition(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) ? value : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/^#?[LP]?/i, "");
  if (!/^\d+$/.test(trimmed)) return null;
  return Number.parseInt(trimmed, 10);
}

export function stripNumberPrefixes(text: string): string {
  const body: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*\d+(?::\s*|\||→\s*)(.*)$/.exec(line);
    if (!match) {
      body.push(line);
      continue;
    }
    if (body.length && body.at(-1) !== "") body.push("");
    if (match[1]) body.push(match[1]);
  }
  return body.join("\n");
}

function resolveHeadingBySlug(blocks: readonly LoroBlock[], slug: string): ScopeResult {
  const headings: Array<{ index: number; block: LoroBlock }> = [];
  blocks.forEach((block, index) => {
    if (block.headingLevel() !== undefined) headings.push({ index, block });
  });
  const slugs = headingSlugs(headings.map(({ block }) => block.text()));
  const wanted = normalizeRequestedSlug(slug);
  const pos = slugs.findIndex((entry) => entry === wanted);
  if (pos < 0) return notFound(sectionNotFoundMessage(slug));
  return sectionFromHeading(blocks, headings[pos].index);
}

export function numberedOutlineSections(
  projected: readonly ProjectedBlock[],
): Map<LoroBlock, string | undefined> {
  const headings: Array<{ block: LoroBlock }> = [];
  for (const { ref: block } of projected) {
    if (block.headingLevel() !== undefined) headings.push({ block });
  }
  const slugs = headingSlugs(headings.map(({ block }) => block.text()));
  return new Map(headings.map(({ block }, i) => [block, slugs[i]]));
}

function sectionFromHeading(blocks: readonly LoroBlock[], headingIndex: number): ScopeResult {
  const heading = blocks[headingIndex];
  const endIndex = sectionEndIndex(blocks.length, headingIndex, (index) =>
    blocks[index].headingLevel(),
  );
  return {
    ok: true,
    scope: {
      ...scopeFromIndexes("section", blocks, headingIndex, endIndex),
      heading,
      headingLevel: heading.headingLevel() ?? 1,
    },
  };
}

function scopeFromIndexes(
  kind: BlockScope["kind"],
  allBlocks: readonly LoroBlock[],
  startIndex: number,
  endIndex: number,
): BlockScope {
  if (allBlocks.length === 0) return { kind, blocks: [], startIndex: 0, endIndex: -1 };
  return { kind, blocks: allBlocks.slice(startIndex, endIndex + 1), startIndex, endIndex };
}

function notFound(message: string, documentBlocks?: number): ScopeFailure {
  return { ok: false, code: "not_found", message, ...(documentBlocks !== undefined ? { documentBlocks } : {}) };
}

function invalid(message: string): ScopeFailure {
  return { ok: false, code: "invalid_write", message };
}

function truncateWords(text: string, maxWords = 8): string {
  const words = [...text.matchAll(/\S+/g)];
  if (words.length <= maxWords) return text;
  const lastWord = words[maxWords - 1];
  const end = (lastWord?.index ?? 0) + (lastWord?.[0].length ?? 0);
  return text.slice(0, end);
}

function critic(was: string, now: string): string {
  const parts = wordDiff(was, now);
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const next = parts[i + 1];
    if (part.kind === "same") out += escaped(part.text);
    else if (next && next.kind !== "same") {
      const [w, n] = part.kind === "removed" ? [part, next] : [next, part];
      out += `{~~${escaped(w.text)}~>${escaped(n.text)}~~}`;
      i++;
    } else out += part.kind === "added" ? `{++${escaped(part.text)}++}` : `{--${escaped(part.text)}--}`;
  }
  return out;
}

const escaped = (text: string) => text.replace(/([+\-~<=])\}/g, "$1\\}").replace(/~>/g, "~\\>");

const WINDOW = 120;
const SLACK = 24;

function grepExcerpt(passage: ViewPassage, verbose: boolean): { text: string; whole: boolean } {
  if (verbose) return { text: passage.excerpt, whole: true };
  const flat = passage.excerpt.replace(/\s+/gu, " ").trim();
  const flatOffset = (offset: number) =>
    passage.excerpt.slice(0, offset).replace(/\s+/gu, " ").trimStart().length;
  const at = passage.anchor ? Math.min(flatOffset(passage.anchor.start), flat.length) : 0;
  const length = passage.anchor ? Math.max(flatOffset(passage.anchor.end) - at, 0) : 0;
  let start = at - WINDOW > SLACK ? at - WINDOW : 0;
  let end = flat.length - (at + length + WINDOW) > SLACK ? at + length + WINDOW : flat.length;
  if (start > 0) {
    const space = flat.indexOf(" ", start);
    if (space >= 0 && space < at) start = space + 1;
  }
  if (end < flat.length) {
    const space = flat.lastIndexOf(" ", end);
    if (space > at + length) end = space;
  }
  const cutStart = start > 0;
  const cutEnd = end < flat.length;
  return {
    text: `${cutStart ? "…" : ""}${flat.slice(start, end)}${cutEnd ? "…" : ""}`,
    whole: !cutStart && !cutEnd,
  };
}
