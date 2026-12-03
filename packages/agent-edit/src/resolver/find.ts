import { CodecParseError, type SerializedBlock } from "@meridian/markup";
import type { AgentEditCodec } from "../codec-adapter.js";
import type { SpliceCut } from "../links/find-splice.js";
import {
  foldTypography,
  markdownPlainText,
  markdownTextView,
} from "../model/markdown-text-view.js";
import type { DocumentProjection } from "../model/types.js";
import type { BlockScope } from "../view/document-view.js";

export interface FindContext {
  codec: AgentEditCodec;
  projected: DocumentProjection;
}

interface TextFindMatch {
  start: { block: number; offset: number };
  end: { block: number; offset: number };
}

export type FindResult =
  | { ok: true; matches: TextFindMatch[] }
  | {
      ok: false;
      code: "not_found" | "ambiguous_match" | "invalid_write";
      message: string;
      count?: number;
    };

interface SerializedBlockEntry {
  index: number;
  body: string;
  gap: string;
  start: number;
  end: number;
}

export function findTextMatches(
  ctx: FindContext,
  scope: BlockScope,
  find: string,
  all: boolean,
  cleanQuoted: (text: string) => string,
): FindResult {
  if (find.length === 0) return invalid("`find` must not be empty");
  const entries = serializeScopeBlocks(ctx, scope);
  const haystack = joinEntries(entries);
  return matchSerializedText(ctx.codec, entries, haystack, find, all, cleanQuoted);
}

function matchSerializedText(
  codec: AgentEditCodec,
  entries: SerializedBlockEntry[],
  haystack: string,
  find: string,
  all: boolean,
  cleanQuoted: (text: string) => string,
): FindResult {
  const view = markdownTextView(haystack);
  const needle = markdownPlainText(find);
  if (needle.length === 0) return invalid("`oldText` must not be empty");
  const quote = cleanQuoted(find);
  const stripped = markdownPlainText(quote);
  let found = nonOverlappingMatches(view.text, needle);
  if (!found.length && stripped && stripped !== needle)
    found = nonOverlappingMatches(view.text, stripped);
  if (!found.length) {
    const foldedView = foldTypography(view.text);
    found = nonOverlappingMatches(foldedView, foldTypography(needle));
    if (!found.length && stripped && stripped !== needle)
      found = nonOverlappingMatches(foldedView, foldTypography(stripped));
  }
  if (!found.length) {
    const canonical = canonicalMarkdown(codec, quote);
    if (canonical) found = nonOverlappingMatches(view.text, markdownPlainText(canonical));
  }
  if (found.length === 0) return notFound(`Could not find "${find}" in the selected scope`);
  const matches = found
    .map(({ start, end }) => resolveMatch(entries, view.start[start], view.end[end - 1]))
    .filter((match) => match !== null);
  if (matches.length === 0) return invalid("`oldText` must match text inside a block");
  if (matches.length > 1 && !all) {
    return {
      ok: false,
      code: "ambiguous_match",
      message: `Found ${matches.length} matches for "${find}".`,
      count: matches.length,
    };
  }
  return { ok: true, matches };
}

const documentEntriesCache = new WeakMap<DocumentProjection, SerializedBlock[]>();

export function documentEntries(ctx: FindContext): readonly SerializedBlock[] {
  let entries = documentEntriesCache.get(ctx.projected);
  if (!entries) {
    entries = ctx.codec.serializeBlockBodies(ctx.projected.map((block) => block.node));
    documentEntriesCache.set(ctx.projected, entries);
  }
  return entries;
}

export function documentBodies(ctx: FindContext, from: number, to: number): SerializedBlock[] {
  return documentEntries(ctx)
    .slice(from, to + 1)
    .map((entry, index) => (index === 0 ? { ...entry, gap: "" } : entry));
}

function serializeScopeBlocks(ctx: FindContext, scope: BlockScope): SerializedBlockEntry[] {
  const bodies = documentBodies(ctx, scope.startIndex, scope.startIndex + scope.blocks.length - 1);
  let cursor = 0;
  return bodies.map(({ body, gap }, bodyIndex) => {
    const start = cursor + gap.length;
    cursor = start + body.length;
    return { index: scope.startIndex + bodyIndex, body, gap, start, end: cursor };
  });
}

export function canonicalMarkdown(codec: AgentEditCodec, text: string): string | undefined {
  let parsed: ReturnType<AgentEditCodec["parse"]>;
  try {
    parsed = codec.parse(text);
  } catch (cause) {
    if (cause instanceof CodecParseError) return undefined;
    throw cause;
  }
  return joinEntries(codec.serializeBlockBodies(parsed.blocks));
}

export function spellingOnlyNotice(
  codec: AgentEditCodec,
  items: readonly { oldText?: string; newText?: string; position?: string }[],
  cleanQuoted: (text: string) => string,
): string | undefined {
  const notes = new Set<string>();
  for (const { oldText, newText, position } of items) {
    if (!oldText || !newText || position || oldText.trim() === newText.trim()) continue;
    const was = cleanQuoted(oldText).trim();
    const now = newText.trim();
    const stored = canonicalMarkdown(codec, was)?.trim();
    if (!stored || stored !== canonicalMarkdown(codec, now)?.trim()) continue;
    for (const spelling of new Set([now, was])) {
      if (spelling === stored) continue;
      const [original, canonical] = differingLines(spelling, stored);
      notes.add(`No change: ${codeQuote(original)} is stored as ${codeQuote(canonical)}.`);
    }
  }
  return notes.size ? [...notes].join(" ") : undefined;
}

function differingLines(original: string, canonical: string): [string, string] {
  const a = original.split("\n");
  const b = canonical.split("\n");
  let first = 0;
  let last = 0;
  while (first < Math.min(a.length, b.length) && a[first] === b[first]) first++;
  while (first + last < Math.min(a.length, b.length) && a.at(-1 - last) === b.at(-1 - last)) last++;
  return [
    a.slice(first, a.length - last).join("\n") || original,
    b.slice(first, b.length - last).join("\n") || canonical,
  ];
}

function codeQuote(text: string): string {
  const size = Math.max(0, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length)) + 1;
  const delimiter = "`".repeat(size);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${delimiter}${pad}${text}${pad}${delimiter}`;
}

export function joinEntries(entries: ReadonlyArray<{ body: string; gap: string }>): string {
  return entries.map((entry) => entry.gap + entry.body).join("");
}

function nonOverlappingMatches(
  haystack: string,
  needle: string,
): Array<{ start: number; end: number }> {
  const matches: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor <= haystack.length) {
    const index = haystack.indexOf(needle, cursor);
    if (index < 0) break;
    matches.push({ start: index, end: index + needle.length });
    cursor = index + Math.max(needle.length, 1);
  }
  return matches;
}

function resolveMatch(
  entries: readonly SerializedBlockEntry[],
  start: number,
  end: number,
): TextFindMatch | null {
  const overlapsBody = (entry: SerializedBlockEntry) =>
    entry.start < entry.end && start < entry.end && end > entry.start;
  const first = entries.find(overlapsBody);
  const last = entries.findLast(overlapsBody);
  if (!first || !last) return null;

  // Quoted separators can identify a match, but only separators inside it are editable.
  return {
    start: { block: first.index, offset: Math.max(start - first.start, 0) },
    end: { block: last.index, offset: Math.min(end, last.end) - last.start },
  };
}

function notFound(message: string): FindResult {
  return { ok: false, code: "not_found", message };
}

function invalid(message: string): FindResult {
  return { ok: false, code: "invalid_write", message };
}

export interface SplicedGroup {
  text: string;
  cuts: SpliceCut[];
}

export function spliceFindMatches(
  source: string,
  changes: readonly { start: number; end: number; content: string }[],
): SplicedGroup {
  let text = "";
  let cursor = 0;
  const cuts: SpliceCut[] = [];
  for (const { start, end, content } of changes) {
    text += source.slice(cursor, start);
    cuts.push({
      old: { start, end },
      new: { start: text.length, end: text.length + content.length },
    });
    text += content;
    cursor = end;
  }
  text += source.slice(cursor);
  return { text, cuts };
}

export interface TextWindow {
  from: number;
  to: number;
}

const CUT_OPEN = "";
const CUT_CLOSE = "";

export function cutTextWindows(
  ctx: Pick<FindContext, "codec">,
  markdown: string,
  cuts: readonly { start: number; end: number }[],
  blocks: readonly Parameters<AgentEditCodec["serialize"]>[0][number][],
  within: string | null,
): TextWindow[][] | null {
  let marked = "";
  let cursor = 0;
  for (const cut of cuts) {
    marked += `${markdown.slice(cursor, cut.start)}${CUT_OPEN}${markdown.slice(cut.start, cut.end)}${CUT_CLOSE}`;
    cursor = cut.end;
  }
  marked += markdown.slice(cursor);
  let parsed: ReturnType<AgentEditCodec["parse"]>["blocks"];
  try {
    parsed = ctx.codec.parse(marked, { within }).blocks;
  } catch {
    return null;
  }
  if (parsed.length !== blocks.length) return null;
  const windows: TextWindow[][] = [];
  let open: number | null = null;
  let closed = 0;
  for (const [index, block] of parsed.entries()) {
    let text = "";
    const blockWindows: TextWindow[] = [];
    if (open !== null) open = 0;
    for (const char of block.textContent) {
      if (char === CUT_OPEN) {
        if (open !== null) return null;
        open = text.length;
      } else if (char === CUT_CLOSE) {
        if (open === null) return null;
        blockWindows.push({ from: open, to: text.length });
        open = null;
        closed += 1;
      } else text += char;
    }
    if (open !== null) blockWindows.push({ from: open, to: text.length });
    const real = blocks[index]?.textContent;
    if (text === real) {
      windows.push(blockWindows);
      continue;
    }
    // A mark at the block's edge keeps whitespace the real parse trims there.
    // Clamp the windows to the trimmed text; when that whitespace sat outside
    // them, the text around the windows no longer matches and the caller drops them.
    const lead = text.length - text.trimStart().length;
    if (text.trim() !== real) return null;
    const clamp = (at: number) => Math.min(Math.max(at - lead, 0), real.length);
    windows.push(
      blockWindows.map((window) => ({ from: clamp(window.from), to: clamp(window.to) })),
    );
  }
  return open === null && closed === cuts.length ? windows : null;
}
