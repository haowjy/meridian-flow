import type { SerializedBlock } from "@meridian/markup";
import type { AgentEditCodec } from "../codec-adapter.js";
import type { SpliceCut } from "../links/find-splice.js";
import { splitHashline } from "../model/hashline.js";
import type { LoroBlock } from "../model/loro-model.js";
import {
  foldTypography,
  markdownPlainText,
  markdownTextView,
} from "../model/markdown-text-view.js";
import type { ProjectedBlock } from "../model/types.js";
import type { BlockScope } from "./scope.js";

export interface FindContext {
  codec: AgentEditCodec;
  projected: readonly ProjectedBlock[];
}

export interface FindMatch {
  elements: LoroBlock[];
  startIndex: number;
  endIndex: number;
  rangeSource: string;
  rangeStart: number;
  matchStart: number;
  matchEnd: number;
}

export type TextFindMatch = FindMatch;

export type FindResult =
  | { ok: true; matches: TextFindMatch[] }
  | {
      ok: false;
      code: "not_found" | "ambiguous_match" | "invalid_write";
      message: string;
      count?: number;
    };

interface SerializedBlockEntry {
  block: LoroBlock;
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
): FindResult {
  if (find.length === 0) return invalid("`find` must not be empty");
  const entries = serializeScopeBlocks(ctx, scope);
  const haystack = joinEntries(entries);
  return matchSerializedText(entries, haystack, find, all);
}

function matchSerializedText(
  entries: SerializedBlockEntry[],
  haystack: string,
  find: string,
  all: boolean,
): FindResult {
  const view = markdownTextView(haystack);
  const needle = markdownPlainText(find);
  if (needle.length === 0) return invalid("`oldText` must not be empty");
  const stripped = markdownPlainText(stripHashlines(find));
  let found = nonOverlappingMatches(view.text, needle);
  if (!found.length && stripped && stripped !== needle)
    found = nonOverlappingMatches(view.text, stripped);
  if (!found.length) {
    const foldedView = foldTypography(view.text);
    found = nonOverlappingMatches(foldedView, foldTypography(needle));
    if (!found.length && stripped && stripped !== needle)
      found = nonOverlappingMatches(foldedView, foldTypography(stripped));
  }
  const matches = found.map((match) => ({
    start: view.start[match.start],
    end: view.end[match.end - 1],
  }));
  if (matches.length === 0) return notFound(`Could not find "${find}" in the selected scope`);
  if (matches.length > 1 && !all) {
    return {
      ok: false,
      code: "ambiguous_match",
      message: `Found ${matches.length} matches for "${find}".`,
      count: matches.length,
    };
  }

  const resolved = matches.map((match) => resolveMatch(entries, match.start, match.end));
  if (resolved.some((match) => match === null)) {
    return invalid("Could not map find match to editable block range");
  }
  return {
    ok: true,
    matches: resolved.filter((match): match is TextFindMatch => match !== null),
  };
}

function stripHashlines(text: string): string {
  const body: string[] = [];
  for (const line of text.split("\n")) {
    const parsed = splitHashline(line);
    if (!parsed || !/^[0-9a-f]{4,32}$/i.test(parsed.hash)) {
      body.push(line);
      continue;
    }
    // A new hash marks a block boundary, even when the model omits the blank line.
    if (body.length && body.at(-1) !== "") body.push("");
    if (parsed.body) body.push(parsed.body);
  }
  return body.join("\n");
}

const documentEntriesCache = new WeakMap<readonly ProjectedBlock[], SerializedBlock[]>();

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
  const selected = ctx.projected.slice(scope.startIndex, scope.startIndex + scope.blocks.length);
  const bodies = documentBodies(ctx, scope.startIndex, scope.startIndex + scope.blocks.length - 1);
  let cursor = 0;
  return selected.map((block, bodyIndex) => {
    const { body, gap } = bodies[bodyIndex] ?? { body: "", gap: "" };
    const start = cursor + gap.length;
    cursor = start + body.length;
    return { block: block.ref, index: scope.startIndex + bodyIndex, body, gap, start, end: cursor };
  });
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
  const firstIndex = entries.findIndex((entry) => start <= entry.end && end > entry.start);
  const lastIndex = findLastIndex(entries, (entry) => start < entry.end && end >= entry.start);
  if (firstIndex < 0 || lastIndex < firstIndex) return null;
  return resolveRangeMatch(entries.slice(firstIndex, lastIndex + 1), start, end);
}

function resolveRangeMatch(
  entries: readonly SerializedBlockEntry[],
  start: number,
  end: number,
): TextFindMatch | null {
  const first = entries[0];
  const last = entries.at(-1);
  if (!first || !last) return null;
  const rangeSource = joinEntries(entries).slice(first.gap.length);
  const matchStart = start - first.start;
  const matchEnd = end - first.start;
  if (matchStart < 0 || matchEnd < matchStart || matchEnd > rangeSource.length) return null;

  return {
    elements: entries.map((entry) => entry.block),
    startIndex: first.index,
    endIndex: last.index,
    rangeSource,
    rangeStart: first.start,
    matchStart,
    matchEnd,
  };
}

function findLastIndex<T>(items: readonly T[], predicate: (item: T) => boolean): number {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (predicate(items[index])) return index;
  }
  return -1;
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
