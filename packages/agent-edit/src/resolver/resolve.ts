import { CodecParseError, type ParsedContent } from "@meridian/markup";
import type { EditResolutionErrorCode, ResolvedEdit } from "../apply/types.js";
import type { AgentEditCodec } from "../codec-adapter.js";
import type { Block } from "../codec-types.js";
import type { DocumentAddress } from "../document-address.js";
import type { WriteLinkAssigner } from "../links/assign-refs.js";
import type { LoroBlock, LoroDocument } from "../model/loro-model.js";
import { alignBlocks } from "./block-alignment.js";
import {
  cutTextWindows,
  documentBodies,
  documentEntries,
  findTextMatches,
  joinEntries,
  type SplicedGroup,
  spliceFindMatches,
  type TextWindow,
} from "./find.js";
import { type HashLocateContext, hashLocateContext } from "./hash-locator.js";
import { landCopies } from "./land-copies.js";
import { lowerBlock } from "./lower-block.js";
import type { CutWindows, PlainEdit, PlannedStep } from "./planned-step.js";
import {
  type BlockScope,
  resolveScope,
  resolveSearchScope,
  type ScopeFailure,
  type ScopeResult,
} from "./scope.js";

export type WriteCommandName = "insert" | "replace" | "remove";

export interface ResolveWriteParams {
  documentAddress: DocumentAddress;
  command: WriteCommandName;
  content?: string;
  parsedContent?: ParsedContent;
  blocks?: readonly Block[];
  after?: string | number;
  before?: string | number;
  find?: string;
  in?: unknown;
  around?: string;
  position?: "before" | "after";
  all?: boolean;
  wholeDocument?: boolean;
}

export interface ResolveWriteContext {
  doc: LoroDocument | null | undefined;
  codec: AgentEditCodec;
  links: WriteLinks;
}

export type WriteLinks = WriteLinkAssigner | "preassigned";

export type ResolveWriteResult =
  | {
      ok: true;
      edits: ResolvedEdit[];
      caret?: { block: number; offset: number };
      replacements?: number;
    }
  | {
      ok: false;
      error: {
        code: EditResolutionErrorCode;
        message: string;
        details?: Record<string, unknown>;
      };
    };

export type ResolveWriteFailure = Extract<ResolveWriteResult, { ok: false }>;

interface NormalizedParams extends ResolveWriteParams {
  content: string;
}

export type WritePlan =
  | {
      ok: true;
      written: readonly Block[];
      assign(links: WriteLinks): ResolveWriteResult;
    }
  | ResolveWriteFailure;

export function planWrite(
  ctx: Omit<ResolveWriteContext, "links">,
  params: ResolveWriteParams,
): WritePlan {
  const context = planningContext(ctx, params);
  if ("ok" in context) return context;
  const normalized = normalizeParams(context, params);
  const planned = planReplace(context, normalized);
  if ("ok" in planned) return planned;
  return plannedWrites(context, [
    { params: normalized, step: planned.step, index: planned.span.start.block },
  ]);
}

interface Point {
  block: number;
  offset: number;
}

interface Span {
  item: number;
  start: Point;
  end: Point;
}

interface TextChange extends Span {
  first: number;
  last: number;
  from: number;
  to: number;
  content: string;
}

interface PlannedPart {
  params: NormalizedParams;
  index: number;
  step: PlannedStep;
}

const comparePoints = (a: Point, b: Point) =>
  a.block - b.block || (a.offset === b.offset ? 0 : a.offset - b.offset);
const compareSpans = (a: Span, b: Span) =>
  comparePoints(a.start, b.start) || comparePoints(a.end, b.end) || a.item - b.item;

export function planWrites(
  ctx: Omit<ResolveWriteContext, "links">,
  edits: readonly ResolveWriteParams[],
): WritePlan {
  const concreteCtx = planningContext(ctx, edits[0]);
  if ("ok" in concreteCtx) return concreteCtx;
  const parts: PlannedPart[] = [];
  const spans: Span[] = [];
  const text: TextChange[] = [];
  const failAt = (item: number, result: ResolveWriteFailure): ResolveWriteFailure =>
    error(result.error.code, `edits[${item}]: ${result.error.message}`);

  const offsets: number[] = [];
  if (edits.some((item) => item.find !== undefined)) {
    let at = 0;
    for (const entry of documentEntries(concreteCtx)) {
      at += entry.gap.length;
      offsets.push(at);
      at += entry.body.length;
    }
  }
  for (const [item, raw] of edits.entries()) {
    const params = normalizeParams(concreteCtx, raw);
    if (params.find !== undefined) {
      if (params.blocks) return failAt(item, error("invalid_write", COPY_WITH_FIND_MESSAGE));
      const scope = resolveSearchScope(
        concreteCtx,
        params.in ?? fragmentScope(params),
        params.around,
        {
          allowSlugFallback: false,
        },
      );
      if (!scope.ok) return failAt(item, scopeError(scope));
      const found = findTextMatches(concreteCtx, scope.scope, params.find, params.all === true);
      if (!found.ok) return failAt(item, findError(found));
      const entries = documentEntries(concreteCtx);
      for (const match of found.matches) {
        const first = match.startIndex;
        const last = match.endIndex;
        let start = { block: first, offset: match.matchStart };
        let end = {
          block: last,
          offset: match.matchEnd - (match.rangeSource.length - entries[last].body.length),
        };
        let from = offsets[first] + match.matchStart;
        let to = offsets[first] + match.matchEnd;
        if (params.command === "insert") {
          if (params.position === "before") {
            end = start;
            to = from;
          } else {
            start = end;
            from = to;
          }
        }
        const change = { item, start, end, first, last, from, to, content: params.content };
        text.push(change);
        spans.push(change);
      }
      continue;
    }

    const planned =
      params.command === "insert"
        ? planInsert(concreteCtx, params)
        : planReplace(concreteCtx, params);
    if ("ok" in planned) return failAt(item, planned);
    parts.push({ params, index: planned.span.start.block, step: planned.step });
    spans.push({ ...planned.span, item });
  }

  spans.sort(compareSpans);
  let active: Span | undefined;
  for (const span of spans) {
    if (active && active.item !== span.item && comparePoints(span.start, active.end) < 0) {
      const [first, second] = [active.item, span.item].sort((a, b) => a - b);
      return error("invalid_write", `edits[${first}] and edits[${second}] overlap: merge them.`);
    }
    if (!active || comparePoints(span.end, active.end) > 0) active = span;
  }

  const textGroups: { first: number; last: number; changes: TextChange[] }[] = [];
  for (const change of text.sort((a, b) => a.first - b.first || compareSpans(a, b))) {
    const group = textGroups.at(-1);
    if (group && change.first <= group.last) {
      group.last = Math.max(group.last, change.last);
      group.changes.push(change);
    } else {
      textGroups.push({ first: change.first, last: change.last, changes: [change] });
    }
  }
  for (const { first, last, changes } of textGroups.reverse()) {
    const source = joinEntries(documentBodies(concreteCtx, first, last));
    const spliced = spliceFindMatches(
      source,
      changes
        .sort((a, b) => a.from - b.from || a.to - b.to || a.item - b.item)
        .map(({ from, to, content }) => ({
          start: from - offsets[first],
          end: to - offsets[first],
          content,
        })),
    );
    const scope: BlockScope = {
      kind: "range",
      blocks: concreteCtx.blocks.slice(first, last + 1),
      startIndex: first,
      endIndex: last,
    };
    const step = planSplicedGroup(concreteCtx, scope, source, spliced, openAt(concreteCtx, first));
    if ("ok" in step) return failAt(changes[0].item, step);
    parts.push({
      params: normalizeParams(concreteCtx, edits[changes[0].item]),
      index: first,
      step,
    });
  }

  const plan = plannedWrites(concreteCtx, parts);
  if (!edits.every((item) => item.find !== undefined && item.command === "replace")) return plan;
  return {
    ...plan,
    assign(links) {
      const resolved = plan.assign(links);
      return resolved.ok ? { ...resolved, replacements: text.length } : resolved;
    },
  };
}

function planningContext(
  ctx: Omit<ResolveWriteContext, "links">,
  params: ResolveWriteParams,
): ConcreteResolveContext | ResolveWriteFailure {
  const doc = ctx.doc;
  if (!doc)
    return error("document_not_found", `File not found: ${params.documentAddress.filePath}`);
  return { ...hashLocateContext(doc.project()), ...ctx, doc };
}

function plannedWrites(
  ctx: ConcreteResolveContext,
  parts: readonly PlannedPart[],
): Extract<WritePlan, { ok: true }> {
  return {
    ok: true,
    written: parts.flatMap(({ step }) =>
      step.kind === "spliced"
        ? step.parsed.blocks
        : step.kind === "edits" || (step.kind === "insert" && !step.assign)
          ? []
          : step.blocks,
    ),
    assign: (links) => assignPlannedWrite(ctx, parts, links),
  };
}

export function resolveWrite(
  ctx: ResolveWriteContext,
  params: ResolveWriteParams,
): ResolveWriteResult {
  const plan = planWrite(ctx, params);
  return plan.ok ? plan.assign(ctx.links) : plan;
}

interface PlannedWrite {
  step: PlannedStep;
  span: Omit<Span, "item">;
}

function assignPlannedWrite(
  ctx: ConcreteResolveContext,
  parts: readonly PlannedPart[],
  links: WriteLinks,
): ResolveWriteResult {
  const edits: ResolvedEdit[] = [];
  const placements: {
    start: number;
    block: number;
    offset: number;
  }[] = [];
  const replacements: { start: number; shift: number }[] = [];
  // Keep the anchor live until every insert beside it has landed.
  const runs = new Map<LoroBlock | undefined, object>();
  const inserts = parts.filter(({ step }) => step.kind === "insert");
  const rest = parts.filter(({ step }) => step.kind !== "insert").sort((a, b) => b.index - a.index);
  for (const { params, step, index } of [...inserts, ...rest]) {
    const anchor = ctx.blocks[index - 1];
    const preserveBoundary = (edit: ResolvedEdit): ResolvedEdit => {
      const run = runs.get(anchor);
      return run && edit.kind === "insert" && edit.after === anchor
        ? { ...edit, insertionRun: run }
        : edit;
    };
    switch (step.kind) {
      case "edits":
        edits.push(...step.edits.map(preserveBoundary));
        replacements.push({
          start: index,
          shift: step.edits.reduce(
            (shift, edit) => shift + (edit.kind === "insert" ? edit.blocks.length : -1),
            0,
          ),
        });
        break;
      case "insert": {
        const blocks = step.assign ? assignSpan(links, [], step.blocks) : step.blocks;
        const insertionRun = runs.get(step.after) ?? {};
        runs.set(step.after, insertionRun);
        edits.push({ ...insertEdit(params, step.after, blocks), insertionRun });
        replacements.push({ start: step.index - 0.5, shift: blocks.length });
        break;
      }
      case "replace":
      case "spliced": {
        const blocks = assignScope(ctx, step, links);
        edits.push(
          ...replaceScope(
            ctx,
            params,
            step.scope,
            blocks,
            step.kind === "spliced" ? step.windows : null,
          ).map(preserveBoundary),
        );
        replacements.push({
          start: step.scope.startIndex,
          shift: blocks.length - step.scope.blocks.length,
        });
        if (step.kind === "spliced" && step.caret)
          placements.push({ start: step.scope.startIndex, ...step.caret });
        break;
      }
    }
  }
  const placed = placements
    .map((placement) => ({
      block:
        placement.start +
        placement.block +
        replacements
          .filter((replacement) => replacement.start < placement.start)
          .reduce((shift, replacement) => shift + replacement.shift, 0),
      offset: placement.offset,
    }))
    .sort((a, b) => a.block - b.block)
    .at(-1);
  return { ok: true, edits, ...(placed ? { caret: placed } : {}) };
}

function assignScope(
  ctx: ConcreteResolveContext,
  step: Extract<PlannedStep, { kind: "replace" | "spliced" }>,
  links: WriteLinks,
): Block[] {
  if (step.kind === "replace") return assignSpan(links, scopeNodes(ctx, step.scope), step.blocks);
  if (links === "preassigned") return step.parsed.blocks;
  return links.assignSplice({
    oldGroup: step.oldGroup,
    oldText: step.oldText,
    oldSpans: step.oldSpans,
    newText: step.newText,
    parsed: step.parsed,
    cuts: step.cuts,
  });
}

function scopeNodes(ctx: ConcreteResolveContext, scope: BlockScope): Block[] {
  return ctx.projected
    .slice(scope.startIndex, scope.startIndex + scope.blocks.length)
    .map((block) => block.node);
}

function planInsert(
  ctx: ConcreteResolveContext,
  params: NormalizedParams,
): PlannedWrite | ResolveWriteFailure {
  const lowered = lowerInsertPosition(ctx, params);
  if (!lowered.ok) return lowered;
  let blocks: Block[];
  if (params.blocks) {
    blocks = landCopies(
      params.blocks,
      lowered.beside === null ? null : ctx.projected[lowered.beside].node,
    );
  } else {
    const parsed = parseAt(ctx, params, lowered.beside);
    if (!parsed.ok) return parsed;
    blocks = parsed.parsed.blocks;
  }
  return {
    step: {
      kind: "insert",
      after: lowered.after,
      blocks,
      assign: !params.blocks,
      index: lowered.index,
    },
    span: {
      start: { block: lowered.index, offset: -2 },
      end: { block: lowered.index, offset: -2 },
    },
  };
}

const COPY_WITH_FIND_MESSAGE = "from copies whole blocks, so it can't be combined with find";

function insertEdit(
  params: NormalizedParams,
  after: LoroBlock | undefined,
  blocks: readonly Block[],
  newText = params.content,
): Extract<ResolvedEdit, { kind: "insert" }> {
  return {
    documentId: params.documentAddress.documentId,
    file: params.documentAddress.filePath,
    kind: "insert",
    ...(after ? { after } : {}),
    newText,
    blocks,
  };
}

function planReplace(
  ctx: ConcreteResolveContext,
  params: NormalizedParams,
): PlannedWrite | ResolveWriteFailure {
  const target = params.in ?? fragmentScope(params);
  if (target === undefined && !params.wholeDocument) {
    return error("invalid_write", "edit needs `in`, `oldText` or a #heading-slug in path");
  }
  const found = writeScope(ctx, params, target);
  if (!found.ok) return scopeError(found);
  const { scope } = found;
  const span = {
    start: { block: scope.startIndex, offset: -1 },
    end: { block: scope.endIndex, offset: Infinity },
  };
  if (params.blocks) {
    if (params.blocks.length === 0) return error("invalid_write", "from selected no blocks");
    const anchor = scope.startIndex > 0 ? ctx.projected[scope.startIndex - 1]?.ref : undefined;
    const landed = landCopies(
      params.blocks,
      params.wholeDocument ? null : ctx.projected[scope.startIndex].node,
    );
    return {
      span,
      step: {
        kind: "edits",
        edits: [insertEdit(params, anchor, landed), ...deleteEdits(params, scope)],
      },
    };
  }
  if (params.command === "remove" || (params.content.length === 0 && !params.parsedContent))
    return { span, step: { kind: "edits", edits: deleteEdits(params, scope) } };
  const parsed = parseAt(ctx, params, params.wholeDocument ? null : scope.startIndex);
  if (!parsed.ok) return parsed;
  return { span, step: { kind: "replace", scope, blocks: parsed.parsed.blocks } };
}

function writeScope(
  ctx: ConcreteResolveContext,
  params: NormalizedParams,
  target: unknown,
): ScopeResult {
  return params.wholeDocument
    ? resolveSearchScope(ctx)
    : resolveScope(ctx, target, { allowSlugFallback: false });
}

interface ConcreteResolveContext extends Omit<ResolveWriteContext, "links">, HashLocateContext {
  doc: LoroDocument;
}

function normalizeParams(
  ctx: ConcreteResolveContext,
  params: ResolveWriteParams,
): NormalizedParams {
  const content = params.blocks
    ? serializeReplacementBlocks(ctx, [...params.blocks])
    : (params.content ?? "");
  return { ...params, content };
}

function assignSpan(links: WriteLinks, old: readonly Block[], written: readonly Block[]): Block[] {
  return links === "preassigned" ? [...written] : links.assignSpan(old, written);
}

function parseAt(
  ctx: ConcreteResolveContext,
  params: NormalizedParams,
  beside: number | null,
): ResolveWriteFailure | { ok: true; parsed: ParsedContent } {
  if (params.parsedContent) return { ok: true, parsed: params.parsedContent };
  let parsed: ParsedContent;
  try {
    parsed = ctx.codec.parse(params.content, { within: openAt(ctx, beside) });
  } catch (cause) {
    if (cause instanceof CodecParseError) {
      return error("invalid_write", cause.message, { line: cause.line, column: cause.column });
    }
    return error("invalid_write", cause instanceof Error ? cause.message : String(cause));
  }
  return { ok: true, parsed };
}

function openAt(ctx: ConcreteResolveContext, index: number | null): string | null {
  return index === null ? null : (documentEntries(ctx)[index]?.open ?? null);
}

function lowerInsertPosition(
  ctx: ConcreteResolveContext,
  params: NormalizedParams,
): ResolveWriteFailure | { ok: true; after?: LoroBlock; beside: number | null; index: number } {
  const { blocks } = ctx;
  const selector = params.after ?? params.before;
  if (selector !== undefined) {
    const located = resolveScope(ctx, selector, { allowSlugFallback: false });
    if (!located.ok) return scopeError(located);
    if (located.scope.kind !== "block")
      return error("invalid_write", "A block insert needs one block.");
    const beside = located.scope.startIndex;
    const index = params.after !== undefined ? beside + 1 : beside;
    return { ok: true, after: blocks[index - 1], beside, index };
  }
  const fragment = fragmentScope(params);
  if (fragment !== undefined && params.position !== undefined) {
    const found = resolveScope(ctx, fragment, { allowSlugFallback: false });
    if (!found.ok) return scopeError(found);
    const { scope } = found;
    const beside = params.position === "before" ? scope.startIndex : scope.endIndex;
    const index = params.position === "before" && scope.kind !== "section" ? beside : beside + 1;
    return { ok: true, after: blocks[index - 1], beside, index };
  }
  if (params.position === "before") return { ok: true, beside: null, index: 0 };
  return {
    ok: true,
    after: blocks.at(-1),
    beside: params.position === "after" ? null : blocks.length ? blocks.length - 1 : null,
    index: blocks.length,
  };
}

function deleteEdits(params: NormalizedParams, scope: BlockScope): PlainEdit[] {
  return scope.blocks.map((element) => ({
    documentId: params.documentAddress.documentId,
    file: params.documentAddress.filePath,
    kind: "delete",
    block: element,
  }));
}

function planSplicedGroup(
  ctx: ConcreteResolveContext,
  scope: BlockScope,
  oldText: string,
  spliced: SplicedGroup,
  within: string | null,
): PlannedStep | ResolveWriteFailure {
  if (spliced.text.length === 0) return { kind: "replace", scope, blocks: [] };
  try {
    const oldGroup = scopeNodes(ctx, scope);
    const parsed = ctx.codec.parseWithSpans(spliced.text, { within });
    const oldWindows = cutTextWindows(
      ctx,
      oldText,
      spliced.cuts.map((cut) => cut.old),
      oldGroup,
      within,
    );
    const newWindows = cutTextWindows(
      ctx,
      spliced.text,
      spliced.cuts.map((cut) => cut.new),
      parsed.blocks,
      within,
    );
    const last = spliced.cuts.at(-1);
    return {
      kind: "spliced",
      scope,
      oldGroup,
      oldText,
      oldSpans: ctx.codec.parseWithSpans(oldText, { within }).spans,
      newText: spliced.text,
      parsed,
      cuts: spliced.cuts,
      windows: oldWindows && newWindows ? { old: oldWindows, new: newWindows } : null,
      caret:
        caretIn(newWindows) ??
        (last ? caretAtCutEnd(ctx, spliced.text, last.new.end, parsed.blocks, within) : null),
    };
  } catch (cause) {
    if (cause instanceof CodecParseError) {
      return error("invalid_write", cause.message, { line: cause.line, column: cause.column });
    }
    return error("invalid_write", cause instanceof Error ? cause.message : String(cause));
  }
}

function caretAtCutEnd(
  ctx: ConcreteResolveContext,
  markdown: string,
  at: number,
  blocks: readonly Block[],
  within: string | null,
): { block: number; offset: number } | null {
  if (blocks.length === 0) return null;
  const marked = cutTextWindows(ctx, markdown, [{ start: at, end: at }], blocks, within);
  const fromMark = caretIn(marked);
  if (fromMark) return fromMark;
  if (at >= markdown.trimEnd().length) {
    const block = blocks.length - 1;
    return { block, offset: blocks[block].textContent.length };
  }
  if (at <= 0) return { block: 0, offset: 0 };
  try {
    const prefix = ctx.codec.parse(markdown.slice(0, at), { within }).blocks;
    if (prefix.length === 0) return { block: 0, offset: 0 };
    const block = Math.min(prefix.length - 1, blocks.length - 1);
    if (prefix[block].type !== blocks[block].type) return null;
    return {
      block,
      offset: Math.min(prefix[block].textContent.length, blocks[block].textContent.length),
    };
  } catch (cause) {
    if (cause instanceof CodecParseError) return null;
    throw cause;
  }
}

function caretIn(
  windows: TextWindow[][] | null | undefined,
): { block: number; offset: number } | null {
  const block = windows?.findLastIndex((each) => each.length > 0) ?? -1;
  const window = windows?.[block]?.at(-1);
  return window ? { block, offset: window.to } : null;
}

const unclosed = (text: string) => text.replace(/\p{P}+$/u, "");

const endsWithRun = (text: string, run: string) =>
  text.endsWith(run) || unclosed(text).endsWith(run);

function edgeRun(first: string, second: string): string {
  for (let size = second.length; size > 0; size--) {
    const run = second.slice(0, size);
    if (/\s/.test(run[size - 1]) || (size < second.length && !/\s/.test(second[size]))) continue;
    if (!/[\p{L}\p{N}]/u.test(run)) continue;
    for (const end of [first, unclosed(first)]) {
      const at = end.length - size;
      if (at >= 0 && end.endsWith(run) && (at === 0 || /\s/.test(end[at - 1]))) return run;
    }
  }
  return "";
}

function replaceScope(
  ctx: ConcreteResolveContext,
  params: NormalizedParams,
  scope: BlockScope,
  newBlocks: readonly Block[],
  windows: CutWindows | null = null,
): ResolvedEdit[] {
  const edits: ResolvedEdit[] = [];
  const oldBlocks = scope.blocks;
  const oldNodes = scopeNodes(ctx, scope);
  let anchor: LoroBlock | undefined =
    scope.startIndex > 0 ? ctx.projected[scope.startIndex - 1]?.ref : undefined;
  let pendingInsert: Block[] = [];
  let pendingDelete: LoroBlock[] = [];
  let structuralBoundary: object | undefined;
  let pieceOf: number | undefined;
  let insertionRun = {};

  const flushStructural = () => {
    if (pendingInsert.length > 0) {
      edits.push({
        ...insertEdit(
          params,
          anchor,
          pendingInsert,
          serializeReplacementBlocks(ctx, pendingInsert),
        ),
        structuralBoundary,
        insertionRun,
        ...(pieceOf === undefined ? {} : { pieceOf: oldBlocks[pieceOf] }),
      });
    }
    for (const block of pendingDelete) {
      edits.push({
        documentId: params.documentAddress.documentId,
        file: params.documentAddress.filePath,
        kind: "delete",
        block,
        structuralBoundary,
        ...(pieceOf === undefined ? {} : { pieceOf: oldBlocks[pieceOf] }),
      });
    }
    pendingInsert = [];
    pendingDelete = [];
    structuralBoundary = undefined;
    pieceOf = undefined;
  };

  const steps = alignBlocks(oldNodes, newBlocks);
  const stays = new Map<number, string>();
  for (const step of steps)
    if (step.kind === "keep" || step.kind === "change")
      stays.set(step.old, newBlocks[step.next].textContent);
  for (const step of steps) {
    switch (step.kind) {
      case "remove":
        if (structuralBoundary !== step.structuralBoundary || pieceOf !== step.pieceOf)
          flushStructural();
        structuralBoundary = step.structuralBoundary;
        pieceOf = step.pieceOf;
        pendingDelete.push(oldBlocks[step.old]);
        break;
      case "add":
        if (structuralBoundary !== step.structuralBoundary || pieceOf !== step.pieceOf)
          flushStructural();
        structuralBoundary = step.structuralBoundary;
        pieceOf = step.pieceOf;
        pendingInsert.push(newBlocks[step.next]);
        break;
      case "change": {
        flushStructural();
        const before = oldNodes[step.old];
        const after = newBlocks[step.next];
        const lowered = lowerBlock(before, after, {
          placed: windows && [windows.old[step.old], windows.new[step.next]],
          editors: (path) => oldBlocks[step.old].unitEditors(path),
          shownBy: {
            codec: ctx.codec,
            place: () => {
              const { body, open } = documentEntries(ctx)[scope.startIndex + step.old];
              return { body, open };
            },
          },
        });
        anchor = oldBlocks[step.old];
        insertionRun = {};
        const tookFrom = after.isTextblock
          ? [step.old - 1, step.old + 1].filter((at) => {
              const other = oldNodes[at];
              if (!other?.isTextblock) return false;
              const [was, now] = [before.textContent, after.textContent];
              const left = stays.get(at);
              if (at < step.old) {
                const run = edgeRun(other.textContent, now);
                return run !== "" && !was.startsWith(run) && !(left && endsWithRun(left, run));
              }
              const run = edgeRun(now, other.textContent);
              return run !== "" && !endsWithRun(was, run) && !left?.startsWith(run);
            })
          : [];
        if (lowered.length > 0)
          edits.push({
            documentId: params.documentAddress.documentId,
            file: params.documentAddress.filePath,
            block: oldBlocks[step.old],
            structuralBoundary: step.structuralBoundary,
            kind: "ops",
            ops: lowered,
            ...(tookFrom.length > 0 ? { tookFrom: tookFrom.map((at) => oldBlocks[at]) } : {}),
          });
        break;
      }
      case "keep":
        flushStructural();
        anchor = oldBlocks[step.old];
        insertionRun = {};
        break;
    }
  }
  flushStructural();

  return edits;
}

function serializeReplacementBlocks(
  ctx: Pick<ConcreteResolveContext, "codec">,
  blocks: Block[],
): string {
  return trimOneTrailingNewline(ctx.codec.serialize(blocks));
}

function fragmentScope(params: NormalizedParams): string | undefined {
  return params.documentAddress.fragment ? `#${params.documentAddress.fragment}` : undefined;
}

function trimOneTrailingNewline(value: string): string {
  return value.endsWith("\n") ? value.slice(0, -1) : value;
}

function scopeError(result: ScopeFailure): ResolveWriteFailure {
  if (result.code === "ambiguous") return error("ambiguous_match", result.message);
  return error(
    result.code,
    result.message,
    result.documentBlocks === undefined ? undefined : { documentBlocks: result.documentBlocks },
  );
}

function findError(
  result: Extract<ReturnType<typeof findTextMatches>, { ok: false }>,
): ResolveWriteFailure {
  return error(
    result.code,
    result.message,
    result.count === undefined ? undefined : { count: result.count },
  );
}

function error(
  code: EditResolutionErrorCode,
  message: string,
  details?: Record<string, unknown>,
): ResolveWriteFailure {
  return { ok: false, error: { code, message, ...(details ? { details } : {}) } };
}
