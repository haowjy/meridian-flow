import type { LoroDocument } from "@meridian/agent-edit/integration";
import type { CommentRange } from "@meridian/contracts/comments";
import {
  type BlockId,
  COMMENT_MARK,
  COMMENT_STYLE_PREFIX,
  type ShapeBlock,
  type ShapeOp,
} from "@meridian/document-model";
import { BOUND_QUOTE_SEPARATOR, type PassageQuote, passageQuote } from "@meridian/markup/comments";

type TextBlock = Extract<ShapeBlock, { kind: "text" }>;
type IndexedTextBlock = { block: TextBlock; lineNumber: number };
type Span = { blockId: string; from: number; to: number };
export type CommentRun = Span & {
  textFrom: number;
  textTo: number;
  text: string;
  atom: boolean;
  markable: boolean;
  comments: readonly string[];
};
export type CommentMarkLocation = {
  spans: CommentRun[];
  text: string;
  lineNumber: number;
  lineText: string;
};
const MIN_STANDALONE_QUOTE_LENGTH = 24;

function* textBlocks(
  blocks: readonly ShapeBlock[],
  lineNumber?: number,
): Iterable<IndexedTextBlock> {
  for (const [index, block] of blocks.entries()) {
    const line = lineNumber ?? index + 1;
    if (block.kind === "container") yield* textBlocks(block.children, line);
    else yield { block, lineNumber: line };
  }
}

function commentIdsOf(marks: Readonly<Record<string, unknown>>): string[] {
  const ids: string[] = [];
  for (const [key, value] of Object.entries(marks)) {
    if (key.startsWith(COMMENT_STYLE_PREFIX) && value) {
      ids.push(key.slice(COMMENT_STYLE_PREFIX.length));
    }
  }
  return ids;
}

function runsOf(doc: LoroDocument, block: TextBlock): CommentRun[] {
  const markable = doc.docs.shape.node(block.node)?.allowsMark(COMMENT_MARK) === true;
  let unit = 0;
  let textOffset = 0;
  return block.inline.map((item) => {
    const from = unit;
    const textFrom = textOffset;
    const isRef = item.kind === "inline" && item.node === "reference";
    const text =
      item.kind === "text" ? item.text : isRef ? String(item.attrs.label ?? "") : "\uFFFC";
    const unitLen = item.kind === "text" ? item.text.length : 1;
    unit += unitLen;
    textOffset += text.length;
    return {
      blockId: block.id,
      from,
      to: unit,
      textFrom,
      textTo: textOffset,
      text,
      atom: item.kind !== "text",
      markable: markable && (item.kind === "text" || isRef),
      comments: commentIdsOf(item.marks),
    };
  });
}

const joined = (runs: readonly CommentRun[]) => runs.map(({ text }) => text).join("");
const plainLineText = (runs: readonly CommentRun[]) =>
  runs.map(({ text }) => (text === "\uFFFC" ? "" : text)).join("");

function unitOffsetInBlock(
  runs: readonly CommentRun[],
  textPos: number,
  side: "start" | "end",
): number {
  for (const run of runs) {
    if (!run.atom) {
      if (textPos >= run.textFrom && textPos <= run.textTo) {
        return run.from + (textPos - run.textFrom);
      }
      continue;
    }
    if (textPos === run.textFrom) return run.from;
    if (textPos > run.textFrom && textPos < run.textTo) {
      return side === "start" ? run.from : run.to;
    }
    if (textPos === run.textTo) return run.to;
  }
  return runs.at(-1)?.to ?? 0;
}

function rangeFromOffsets(
  blocks: readonly TextBlock[],
  runsByBlock: readonly (readonly CommentRun[])[],
  lines: readonly string[],
  start: number,
  end: number,
): CommentRange | undefined {
  const point = (position: number, side: "start" | "end") => {
    let from = 0;
    for (const [i, line] of lines.entries()) {
      if (position <= from + line.length) {
        return {
          blockId: blocks[i].id,
          offset: unitOffsetInBlock(runsByBlock[i], Math.max(0, position - from), side),
        };
      }
      from += line.length + 2;
    }
  };
  const from = point(start, "start");
  const to = point(end, "end");
  return from && to ? { from, to } : undefined;
}

function passageRange(
  blocks: readonly TextBlock[],
  runs: CommentRun[][],
  passage: string,
): CommentRange | undefined {
  const lines = runs.map(joined);
  const text = lines.join("\n\n");
  const start = text.indexOf(passage);
  if (start < 0) return undefined;
  return rangeFromOffsets(blocks, runs, lines, start, start + passage.length);
}

function findQuoteMatches(
  text: string,
  quote: string,
  quoteLength?: number,
): Array<{ start: number; end: number }> {
  const matches: Array<{ start: number; end: number }> = [];
  if (
    quoteLength !== undefined &&
    quoteLength > quote.length &&
    quote.includes(BOUND_QUOTE_SEPARATOR)
  ) {
    const sep = quote.indexOf(BOUND_QUOTE_SEPARATOR);
    const head = quote.slice(0, sep);
    const tail = quote.slice(sep + BOUND_QUOTE_SEPARATOR.length);
    if (!head || !tail) return matches;
    let pos = 0;
    while (pos <= text.length - head.length) {
      const start = text.indexOf(head, pos);
      if (start < 0) break;
      const end = start + quoteLength;
      if (end <= text.length && text.slice(end - tail.length, end) === tail) {
        matches.push({ start, end });
      }
      pos = start + 1;
    }
    return matches;
  }
  if (!quote) return matches;
  let pos = 0;
  while (pos <= text.length - quote.length) {
    const start = text.indexOf(quote, pos);
    if (start < 0) break;
    matches.push({ start, end: start + quote.length });
    pos = start + 1;
  }
  return matches;
}

export function quoteRange(
  doc: LoroDocument,
  stored: { quote: string; prefix?: string; suffix?: string; quoteLength?: number },
): CommentRange | undefined {
  const blocks = [...textBlocks(doc.top())].map(({ block }) => block);
  const runsByBlock = blocks.map((block) => runsOf(doc, block));
  const lines = runsByBlock.map(joined);
  const text = lines.join("\n\n");
  const { quote, prefix, suffix, quoteLength } = stored;
  const matches = findQuoteMatches(text, quote, quoteLength);
  if (!matches.length) return undefined;

  const hasPrefix = (m: { start: number; end: number }) =>
    !!prefix && m.start >= prefix.length && text.slice(m.start - prefix.length, m.start) === prefix;
  const hasSuffix = (m: { start: number; end: number }) =>
    !!suffix &&
    m.end + suffix.length <= text.length &&
    text.slice(m.end, m.end + suffix.length) === suffix;

  if (prefix && suffix) {
    const both = matches.filter((m) => hasPrefix(m) && hasSuffix(m));
    if (both.length === 1)
      return rangeFromOffsets(blocks, runsByBlock, lines, both[0].start, both[0].end);
  }
  if (prefix || suffix) {
    const either = matches.filter((m) => hasPrefix(m) || hasSuffix(m));
    if (either.length === 1)
      return rangeFromOffsets(blocks, runsByBlock, lines, either[0].start, either[0].end);
  }
  const effectiveLength = quoteLength ?? quote.length;
  if (effectiveLength >= MIN_STANDALONE_QUOTE_LENGTH && matches.length === 1) {
    return rangeFromOffsets(blocks, runsByBlock, lines, matches[0].start, matches[0].end);
  }
  return undefined;
}

export function selection(doc: LoroDocument, range?: CommentRange, passage?: string): CommentRun[] {
  const blocks = [...textBlocks(doc.top())].map(({ block }) => block);
  const runs = blocks.map((block) => runsOf(doc, block));
  const selected = range ?? (passage ? passageRange(blocks, runs, passage) : undefined);
  if (!selected) return [];
  const first = blocks.findIndex((block) => block.id === selected.from.blockId);
  const last = blocks.findIndex((block) => block.id === selected.to.blockId);
  if (first < 0 || last < 0) return [];
  const reversed = first > last || (first === last && selected.from.offset > selected.to.offset);
  const start = reversed ? last : first;
  const end = reversed ? first : last;
  const from = reversed ? selected.to.offset : selected.from.offset;
  const to = reversed ? selected.from.offset : selected.to.offset;
  return runs.slice(start, end + 1).flatMap((rows, index) =>
    rows.flatMap((run) => {
      const left = index === 0 ? Math.max(from, run.from) : run.from;
      const right = start + index === end ? Math.min(to, run.to) : run.to;
      return left < right
        ? [
            {
              ...run,
              from: left,
              to: right,
              textFrom: run.atom ? run.textFrom : run.textFrom + (left - run.from),
              textTo: run.atom ? run.textTo : run.textFrom + (right - run.from),
              text: run.atom ? run.text : run.text.slice(left - run.from, right - run.from),
            },
          ]
        : [];
    }),
  );
}

export function snippet(runs: readonly CommentRun[]): string {
  return runs
    .map((run, i) =>
      i === 0 || runs[i - 1].blockId === run.blockId
        ? (i > 0 && runs[i - 1].to < run.from ? " … " : "") + run.text
        : `\n\n${run.text}`,
    )
    .join("");
}

export function extractQuote(doc: LoroDocument, runs: readonly CommentRun[]): PassageQuote | null {
  if (!runs.length) return null;
  const passage = snippet(runs);
  if (!passage) return null;
  const firstRun = runs[0];
  const lastRun = runs[runs.length - 1];
  const lines = new Map<string, string>();
  for (const { block } of textBlocks(doc.top())) {
    if (block.id === firstRun.blockId || block.id === lastRun.blockId) {
      lines.set(block.id, joined(runsOf(doc, block)));
    }
  }
  return passageQuote(
    passage,
    { line: lines.get(firstRun.blockId) ?? "", from: firstRun.textFrom },
    { line: lines.get(lastRun.blockId) ?? "", to: lastRun.textTo },
  );
}

export function commentMarkSpans(
  doc: LoroDocument,
  commentId?: string,
): Map<string, CommentMarkLocation> {
  const byId = new Map<string, { spans: CommentRun[]; lineNumber: number; lineText: string }>();
  for (const { block, lineNumber } of textBlocks(doc.top())) {
    const runs = runsOf(doc, block);
    let cachedLineText: string | null = null;
    for (const run of runs) {
      for (const id of run.comments) {
        if (commentId && id !== commentId) continue;
        let entry = byId.get(id);
        if (!entry) {
          cachedLineText ??= plainLineText(runs);
          entry = { spans: [], lineNumber, lineText: cachedLineText };
          byId.set(id, entry);
        }
        entry.spans.push(run);
      }
    }
  }
  const result = new Map<string, CommentMarkLocation>();
  for (const [id, entry] of byId) {
    result.set(id, {
      spans: entry.spans,
      text: snippet(entry.spans),
      lineNumber: entry.lineNumber,
      lineText: entry.lineText,
    });
  }
  return result;
}

export function markQuotes(
  doc: LoroDocument,
  items: readonly { commentId: string; quote: Parameters<typeof quoteRange>[1] }[],
): void {
  const existing = commentMarkSpans(doc);
  for (const { commentId, quote } of items) {
    if (existing.has(commentId)) continue;
    const range = quoteRange(doc, quote);
    if (range) markSelection(doc, selection(doc, range), commentId);
  }
}

export function markSelection(
  doc: LoroDocument,
  runs: readonly CommentRun[],
  commentId: string,
): CommentRun[] {
  const markable = runs.filter((run) => run.markable);
  const byBlock = new Map<string, Extract<ShapeOp, { kind: "text" }>["formats"][number][]>();
  const styleKey = `${COMMENT_STYLE_PREFIX}${commentId}`;
  for (const span of markable) {
    const formats = byBlock.get(span.blockId) ?? [];
    formats.push({ from: span.from, to: span.to, mark: styleKey, value: true });
    byBlock.set(span.blockId, formats);
  }
  if (byBlock.size === 0) return markable;
  const applied = doc.apply(
    [...byBlock].map(([block, formats]) => ({
      kind: "text",
      block: block as BlockId,
      splices: [],
      formats,
    })),
  );
  if (!applied.ok) throw new Error(applied.message);
  return markable;
}
