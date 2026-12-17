import { defaultHandlers, type Handle, type Unsafe } from "mdast-util-to-markdown";
import type { Node as PMNode, Schema } from "prosemirror-model";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { type PluggableList, unified } from "unified";

import type { MdastRoot } from "./ast.js";
import { CodecParseError } from "./error.js";
import { splitFrontmatter } from "./frontmatter.js";
import { EMPTY_PARAGRAPH_SENTINEL, flattenMdast, parseFlatBlock } from "./helpers.js";
import { blockOccurrenceSpans } from "./link-occurrences.js";
import { attentionHandlers } from "./markdown/attention.js";
import { exportText } from "./markdown/export-text.js";
import { markdownParser } from "./markdown-parse.js";
import { originalOffset, originalSource, type PreparedSource } from "./prepared-source.js";
import { blockSourceMap, sourceRange } from "./presentation-source-map.js";
import { type CodecRuntime, MARKDOWN_STRINGIFY_OPTIONS, withRuntime } from "./runtime.js";
import { type SerializedBlock, serializeNested } from "./serialize-nested.js";
import {
  markdownOpenCode,
  parseStreamingDocument,
  type RepairTail,
  repairableTail,
} from "./streaming.js";
import type {
  BuildOptions,
  CodecParseErrorLocation,
  DocumentLinkScope,
  MarkupCodec,
  MarkupCodecBuilder,
  MarkupPlugin,
  OccurrenceSpan,
  ParseContext,
  ParseOptions,
  PresentationSourceRun,
  SerializeContext,
  SourceRange,
} from "./types.js";

/** Not a thematic break after any list marker, `*` included. */
const STUB_RULE = "___";

const NON_CODEC_SCHEMA_NODES = new Set(["doc", "text", "table_row", "table_header", "table_cell"]);

export function requiredBlockNamesForSchema(schema: Schema): string[] {
  return Object.keys(schema.nodes).filter((name) => !NON_CODEC_SCHEMA_NODES.has(name));
}

export function createMarkupCodec(options: { schema: Schema }): MarkupCodecBuilder {
  const plugins: MarkupPlugin[] = [];
  return {
    use(plugin: MarkupPlugin) {
      plugins.push(plugin);
      return this;
    },
    build(buildOptions?: BuildOptions) {
      return buildMarkupCodec(options.schema, plugins, buildOptions ?? {});
    },
  };
}

function buildMarkupCodec(
  schema: Schema,
  plugins: readonly MarkupPlugin[],
  options: BuildOptions,
): MarkupCodec {
  const blocks = [...plugins].reverse().flatMap((plugin) => [...(plugin.blocks ?? [])]);
  const marks = plugins.flatMap((plugin) => [...(plugin.marks ?? [])]);
  const remarkPlugins = plugins.flatMap((plugin) => plugin.remarkPlugins ?? []) as PluggableList;
  const preprocessors = plugins
    .map((plugin) => plugin.preprocess)
    .filter((hook): hook is NonNullable<MarkupPlugin["preprocess"]> => hook !== undefined)
    .reverse();
  const postParsers = plugins
    .map((plugin) => plugin.postParse)
    .filter((hook): hook is NonNullable<MarkupPlugin["postParse"]> => hook !== undefined);
  const postSerializers = plugins
    .map((plugin) => plugin.postSerializeBlock)
    .filter((hook): hook is NonNullable<MarkupPlugin["postSerializeBlock"]> => hook !== undefined);

  const blockMap = uniqueCodecMap(blocks, "block");
  const markMap = uniqueCodecMap(marks, "mark");
  const frontmatterCodec = schema.nodes.frontmatter && blockMap.get("frontmatter");

  for (const markName of Object.keys(schema.marks)) {
    if (!markMap.has(markName))
      throw new Error(`codec missing MarkCodec for schema mark "${markName}"`);
  }
  const requiredBlockNames = new Set([
    ...(options.requiredBlockNames ?? []),
    ...(options.requireSchemaBlockCoverage ? requiredBlockNamesForSchema(schema) : []),
  ]);
  for (const blockName of requiredBlockNames) {
    if (!blockMap.has(blockName))
      throw new Error(`codec missing BlockCodec for schema node "${blockName}"`);
  }

  const parseProcessor = markdownParser(remarkPlugins).freeze();
  const stringifier = (text: Handle) => {
    const processor = unified()
      .use(remarkStringify, {
        ...MARKDOWN_STRINGIFY_OPTIONS,
        handlers: { ...attentionHandlers, text },
      })
      .use(remarkGfm, { tablePipeAlign: false })
      .use(remarkPlugins)
      .freeze();
    return (root: MdastRoot): string =>
      processor.stringify(root as Parameters<typeof processor.stringify>[0]);
  };
  const textHandler = options.export ? exportText : defaultHandlers.text;
  const stringifyFull = stringifier(textHandler);
  const stringifyMinimal = stringifier(minimalTextHandler(textHandler));

  const preprocess = (content: string): PreparedSource =>
    preprocessors.reduce((current, hook) => {
      const next = hook(current.value);
      if (typeof next === "string") {
        return next === current.value ? current : originalSource(next);
      }
      if (!next.originalOffsets) return { value: next.value };
      return {
        value: next.value,
        originalOffsets: next.originalOffsets.map((offset) => originalOffset(current, offset)),
      };
    }, originalSource(content));

  const parsePreparedMarkdown = (source: string): MdastRoot => {
    try {
      return postParsers.reduce(
        (current, hook) => hook(current, source),
        parseProcessor.parse(source) as MdastRoot,
      );
    } catch (error) {
      throw toCodecParseError(error);
    }
  };
  const parseMarkdown = (content: string): MdastRoot =>
    parsePreparedMarkdown(preprocess(content).value);
  const stringifyMarkdown = (root: MdastRoot, inListItem = false): string => {
    const scan = scanRelaxedRoot(root, !options.export);
    if (scan.mask === 0) return stringifyFull(root);
    const minimal = stringifyMinimal(root);
    if (isProvablySafeMinimal(minimal, inListItem, scan.mask, scan.hasInlineMarkup)) {
      return minimal;
    }
    // A list item's first line can become a task checkbox, so check it under a marker.
    const sample = (value: string) => (inListItem ? prefixListItem(value) : value);
    try {
      const minimalSample = sample(minimal);
      const parsedMinimal = parseMarkdown(minimalSample);
      const candidate = inListItem ? unwrapListItem(parsedMinimal) : parsedMinimal;
      if (candidate !== null && sameMdast(candidate, root)) {
        return minimal;
      }
      const full = stringifyFull(root);
      if (minimal === full) return minimal;
      if (
        hasLiteralFallbackNode(parsedMinimal, schema) &&
        !hasMdastNodeType(parsedMinimal, "definition") &&
        sameParsedBlocks(minimalSample, sample(full))
      ) {
        return minimal;
      }
      if (scan.canonical) return full;
      if (sameMdast(parsedMinimal, parseMarkdown(sample(full)))) {
        return minimal;
      }
      return full;
    } catch {
      // Minimal escaping that triggers a parse error (e.g. MDX) falls back to full escaping.
      return stringifyFull(root);
    }
  };

  const sameParsedBlocks = (minimalSample: string, fullSample: string): boolean => {
    let sentinel = "meridian_block_sentinel";
    while (minimalSample.includes(sentinel) || fullSample.includes(sentinel)) {
      sentinel += "_x";
    }
    const suffix = `\n\n**${sentinel}**`;
    const minimalBlocks = parseBlocks(minimalSample + suffix, { schema });
    const fullBlocks = parseBlocks(fullSample + suffix, { schema });
    return (
      minimalBlocks.length === fullBlocks.length &&
      minimalBlocks.every((block, index) => {
        const expected = fullBlocks[index];
        return expected !== undefined && block.eq(expected);
      })
    );
  };

  const parseBlocks = (content: string, baseCtx: ParseContext): PMNode[] =>
    parseTopLevel(content, baseCtx, false).blocks;

  const parseTopLevel = (
    content: string,
    baseCtx: ParseContext,
    withSpans: boolean,
    withSourceMap = false,
    withRepairTail = false,
    withBlockRanges = false,
  ): {
    blocks: PMNode[];
    spans: OccurrenceSpan[];
    sourceMap: PresentationSourceRun[];
    blockRanges: (SourceRange | null)[];
    repairTail: RepairTail | null;
  } => {
    const prepared = preprocess(content);
    const source = prepared.value;
    const runtime = makeRuntime(source);
    const ctx = withRuntime<ParseContext>({ schema: baseCtx.schema }, runtime);
    if (withSourceMap) runtime.inlineOrigins = [];
    const tree = parsePreparedMarkdown(source);
    const blocks: PMNode[] = [];
    const spans: OccurrenceSpan[] = [];
    const sourceMap: PresentationSourceRun[] = [];
    const blockRanges: (SourceRange | null)[] = [];
    let repairTail: RepairTail | null = null;
    for (const flat of flattenMdast(tree.children)) {
      if (runtime.inlineOrigins) runtime.inlineOrigins.length = 0;
      const node = parseFlatBlock(flat, ctx);
      if (node === null) continue;
      if (withSourceMap)
        sourceMap.push(
          ...blockSourceMap(
            node,
            blocks.length,
            runtime.inlineOrigins ?? [],
            source === content ? source : null,
          ),
        );
      blocks.push(node);
      if (withBlockRanges) {
        const range = flat.value !== null ? sourceRange(flat.value) : null;
        blockRanges.push(
          range
            ? {
                from: originalOffset(prepared, range.from),
                to: originalOffset(prepared, range.to),
              }
            : null,
        );
      }
      if (withSpans && flat.value !== null)
        spans.push(
          ...blockOccurrenceSpans(
            node,
            flat.value,
            source === content ? source : null,
            content.length,
          ),
        );
    }
    const last = tree.children.at(-1);
    if (withRepairTail && last && repairableTail(last, source.length)) {
      const from = originalOffset(prepared, sourceRange(last)?.from ?? 0);
      repairTail = { from: physicalLineStart(content, from) };
    }
    return { blocks, spans, sourceMap, blockRanges, repairTail };
  };

  const parseDocument = (
    content: string,
    withSpans: boolean,
    withSourceMap = false,
    withRepairTail = false,
    within: string | null = null,
    withBlockRanges = false,
  ) => {
    if (content.trim().length === 0)
      return {
        blocks: [schema.node("paragraph")],
        spans: [],
        sourceMap: [],
        blockRanges: withBlockRanges ? [null] : [],
        repairTail: null,
      };
    if (within) {
      const stub = `${within}${STUB_RULE}\n`;
      const parsed = parseTopLevel(
        stub + content,
        { schema },
        withSpans,
        false,
        false,
        withBlockRanges,
      );
      const startIndex =
        parsed.blocks.findIndex((block) => block.type.name === "horizontal_rule") + 1;
      return {
        ...parsed,
        blocks: parsed.blocks.slice(startIndex),
        spans: parsed.spans.map((span) => ({
          start: Math.max(0, span.start - stub.length),
          end: Math.max(0, span.end - stub.length),
        })),
        blockRanges: parsed.blockRanges.slice(startIndex).map((range) =>
          range
            ? {
                from: Math.max(0, range.from - stub.length),
                to: Math.max(0, range.to - stub.length),
              }
            : null,
        ),
      };
    }
    const frontmatter = frontmatterCodec && splitFrontmatter(content).frontmatter;
    // Keep body source offsets and error line numbers without feeding YAML to Markdown or MDX.
    const source = frontmatter
      ? content.slice(0, frontmatter.to).replace(/[^\r\n]/g, " ") + content.slice(frontmatter.to)
      : content;
    const parsed = parseTopLevel(
      source,
      { schema },
      withSpans,
      withSourceMap,
      withRepairTail,
      withBlockRanges,
    );
    const prefix = frontmatter && frontmatterCodec?.parse(frontmatter, { schema });
    if (prefix) {
      parsed.blocks.unshift(prefix);
      if (withBlockRanges && frontmatter) {
        const trailingBreak =
          content.slice(frontmatter.from, frontmatter.to).match(/\r?\n$/)?.[0].length ?? 0;
        parsed.blockRanges.unshift({ from: frontmatter.from, to: frontmatter.to - trailingBreak });
      }
      for (const run of parsed.sourceMap) run.at.block++;
    }
    return parsed.blocks.length > 0
      ? parsed
      : {
          ...parsed,
          blocks: [schema.node("paragraph")],
          blockRanges: withBlockRanges ? [null] : [],
          repairTail: null,
        };
  };

  const makeRuntime = (source: string): CodecRuntime => ({
    source,
    schema,
    blocks,
    blockMap,
    markMap,
    parseMarkdown,
    parseBlocks,
    stringifyMarkdown,
    serializeBlock: serializeWithHooks,
    serializeSequence: (blockList, ctx) =>
      serializeNestedBlocks(blockList, ctx, false)
        .map((entry) => entry.gap + entry.body)
        .join(""),
  });

  const serializeWithHooks = (block: PMNode, ctx: SerializeContext): string => {
    const codec = blockMap.get(block.type.name);
    if (!codec) throw new Error(`pm->mdast: unsupported block node "${block.type.name}"`);
    return postSerializers.reduce(
      (current, hook) => hook(block, current, ctx),
      codec.serialize(block, ctx),
    );
  };

  const serializeOne = (block: PMNode, ctx: SerializeContext): string =>
    ensureTrailingNewline(serializeWithHooks(block, ctx));

  const serializeNestedBlocks = (
    blockList: readonly PMNode[],
    ctx: SerializeContext,
    blankEmpty: boolean,
  ): SerializedBlock[] =>
    serializeNested(blockList, (block, facts) => {
      const innermost = facts.steps.at(-1);
      const leadsQuote = innermost?.type === "quote" && innermost.opens;
      const leadsListItem = facts.marker === "item";
      const body = trimOneTrailingNewline(
        serializeOne(block, { ...ctx, leadsQuote, leadsListItem }),
      );
      return blankEmpty && body === EMPTY_PARAGRAPH_SENTINEL ? "" : body;
    });

  const serializeBlocks = (
    blockList: readonly PMNode[],
    links: DocumentLinkScope,
  ): SerializedBlock[] => {
    const runtime = makeRuntime("");
    const ctx = withRuntime<SerializeContext>({ schema, links }, runtime);
    return serializeNestedBlocks(blockList, ctx, true);
  };

  return {
    serializableMarks: new Set(marks.filter((mark) => mark.serialize).map((mark) => mark.name)),

    serialize(blockList: PMNode[], links: DocumentLinkScope): string {
      const runtime = makeRuntime("");
      const ctx = withRuntime<SerializeContext>({ schema, links }, runtime);
      const hasFrontmatter = blockList[0]?.type.name === "frontmatter";
      const entries = serializeNestedBlocks(blockList, ctx, false);
      // A caret line the editor adds after a final fence is not file text.
      while (entries.length > 1 && entries.at(-1)?.body === EMPTY_PARAGRAPH_SENTINEL) entries.pop();
      if (hasFrontmatter && entries.length === 1) return `${entries[0].body}\n\n`;
      const result = entries.map((entry) => entry.gap + entry.body).join("");
      if (result.replace(/\s/g, "").length === 0) return "";
      if (!hasFrontmatter && frontmatterCodec && splitFrontmatter(result).frontmatter)
        return `***${result.slice(3)}\n`;
      return `${result}\n`;
    },

    parse(content: string, parseOptions?: ParseOptions) {
      return { blocks: parseDocument(content, false, false, false, parseOptions?.within).blocks };
    },

    parseWithSpans(content: string, parseOptions?: ParseOptions) {
      const { blocks, spans } = parseDocument(content, true, false, false, parseOptions?.within);
      return { blocks, spans };
    },

    parseWithBlockRanges(content: string, parseOptions?: ParseOptions) {
      const { blocks, blockRanges } = parseDocument(
        content,
        false,
        false,
        false,
        parseOptions?.within,
        true,
      );
      return { blocks, blockRanges };
    },

    parseWithSourceMap(content: string) {
      const { blocks, sourceMap } = parseDocument(content, false, true);
      return { blocks, sourceMap, openCode: markdownOpenCode(blocks, content) };
    },

    serializeBlock(block: PMNode, links: DocumentLinkScope): string {
      return serializeBlocks([block], links)[0]?.body ?? "";
    },

    serializeBlocks,
    parseStreaming(content, streamOptions = {}) {
      return parseStreamingDocument(content, streamOptions, (source) =>
        parseDocument(source, false, false, true),
      );
    },
  };
}

function physicalLineStart(source: string, offset: number): number {
  const newline = source.lastIndexOf("\n", Math.max(0, offset - 1));
  return newline === -1 ? 0 : newline + 1;
}

function toCodecParseError(error: unknown): CodecParseError {
  if (error instanceof CodecParseError) return error;
  const location = parseErrorLocation(error);
  const reason = parseErrorReason(error);
  const where = location.line === undefined ? "" : ` at ${location.line}:${location.column ?? 1}`;
  return new CodecParseError(`Could not parse markdown/MDX${where}: ${reason}`, location, error);
}

function parseErrorLocation(error: unknown): CodecParseErrorLocation {
  const record = asRecord(error);
  const place = asRecord(record?.place);
  const start = asRecord(place?.start);
  const line = numberValue(record?.line) ?? numberValue(start?.line);
  const column = numberValue(record?.column) ?? numberValue(start?.column);
  return { line, column };
}

function parseErrorReason(error: unknown): string {
  const record = asRecord(error);
  const reason = record?.reason;
  if (typeof reason === "string" && reason.length > 0) return reason;
  if (error instanceof Error && error.message.length > 0) return error.message;
  return "invalid syntax";
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function uniqueCodecMap<T extends { name: string }>(
  codecs: readonly T[],
  kind: "block" | "mark",
): Map<string, T> {
  const map = new Map<string, T>();
  for (const codec of codecs) {
    if (map.has(codec.name))
      throw new Error(`duplicate ${kind} codec registration "${codec.name}"`);
    map.set(codec.name, codec);
  }
  return map;
}

function ensureTrailingNewline(value: string): string {
  return `${value.replace(/\n*$/, "")}\n`;
}

function trimOneTrailingNewline(value: string): string {
  return value.endsWith("\n") ? value.slice(0, -1) : value;
}

// Relaxing a character means isProvablySafeMinimal must reject every construct it can open,
// and scanRelaxedRoot must set a RELAX_* bit wherever it occurs.
const RELAXED_PHRASING_CHARS = new Set([
  "*",
  "_",
  "~",
  "[",
  "!",
  "(",
  "&",
  "`",
  "@",
  ".",
  ":",
  "<",
]);
const RELAXED_AT_BREAK_CHARS = new Set(["[", "_", "~", "<"]);
const RELAXED_AUTOLINK = /@|www\.|[ps]:\//i;
const RELAXED_BRACKET = /\[|!$|(?:^|\])\(/;
const CANONICAL_INLINE_TYPES = new Set(["strong", "emphasis", "delete", "inlineCode"]);
const IGNORED_AST_KEYS = new Set(["position", "estree"]);

const RELAX_STAR = 1 << 0;
const RELAX_TILDE = 1 << 1;
const RELAX_UNDER = 1 << 2;
const RELAX_TICK = 1 << 3;
const RELAX_BRACKET = 1 << 4;
const RELAX_AMP = 1 << 5;
const RELAX_AUTOLINK = 1 << 6;
const RELAX_LT = 1 << 7;

function minimalTextHandler(baseText: Handle): Handle {
  let minimal: Unsafe[] | undefined;
  return (node, parent, state, info) => {
    // Each frozen stringifier produces the same rule list on every call; caching it
    // preserves mdast-util-to-markdown's compiled RegExp cache on the rule objects.
    minimal ??= filterMinimalUnsafe(state.unsafe);
    const previous = state.unsafe;
    state.unsafe = minimal;
    try {
      return baseText(node, parent, state, info);
    } finally {
      state.unsafe = previous;
    }
  };
}

function filterMinimalUnsafe(rules: readonly Unsafe[]): Unsafe[] {
  const out: Unsafe[] = [];
  for (const rule of rules) {
    if (rule.atBreak) {
      if (!RELAXED_AT_BREAK_CHARS.has(rule.character)) out.push(rule);
      continue;
    }
    if (!RELAXED_PHRASING_CHARS.has(rule.character)) {
      out.push(rule);
      continue;
    }
    const inConstruct = rule.inConstruct;
    if (inConstruct === "phrasing") continue;
    if (Array.isArray(inConstruct) && inConstruct.includes("phrasing")) {
      const rest = inConstruct.filter((name) => name !== "phrasing");
      if (rest.length > 0) out.push({ ...rule, inConstruct: rest });
      continue;
    }
    out.push(rule);
  }
  return out;
}

function scanRelaxedRoot(
  root: MdastRoot,
  allowCanonical: boolean,
): { mask: number; hasInlineMarkup: boolean; canonical: boolean } {
  let mask = 0;
  let hasInlineMarkup = false;
  let canonical = allowCanonical && root.children.length === 1;
  const top = root.children[0] as { type?: unknown; children?: unknown[] } | undefined;
  if (canonical && top?.type !== "paragraph" && top?.type !== "heading") {
    canonical = false;
  }

  const visit = (node: unknown, isTopBlock: boolean): void => {
    if (!node || typeof node !== "object") return;
    const record = node as { type?: unknown; value?: unknown; children?: unknown[] };
    if (record.type === "text" && typeof record.value === "string") {
      const value = record.value;
      if (canonical && (value.includes("\n") || value.includes("\r"))) {
        canonical = false;
      }
      if (value.includes("*")) mask |= RELAX_STAR;
      if (value.includes("~")) mask |= RELAX_TILDE;
      if (value.includes("_")) mask |= RELAX_UNDER;
      if (value.includes("`")) mask |= RELAX_TICK;
      if (RELAXED_BRACKET.test(value)) mask |= RELAX_BRACKET;
      if (value.includes("&")) mask |= RELAX_AMP;
      if (RELAXED_AUTOLINK.test(value)) mask |= RELAX_AUTOLINK;
      if (value.includes("<")) mask |= RELAX_LT;
      return;
    }
    if (!isTopBlock) {
      hasInlineMarkup = true;
      if (
        canonical &&
        (typeof record.type !== "string" || !CANONICAL_INLINE_TYPES.has(record.type))
      ) {
        canonical = false;
      }
    }
    if (Array.isArray(record.children)) {
      for (const child of record.children) {
        visit(child, false);
      }
    }
  };

  for (const child of root.children) {
    visit(child, true);
  }
  if (canonical && Array.isArray(top?.children) && top.children.length > 0) {
    const first = top.children[0] as { type?: unknown; value?: unknown };
    const last = top.children.at(-1) as { type?: unknown; value?: unknown };
    if (first?.type === "text" && typeof first.value === "string" && /^\s/.test(first.value)) {
      canonical = false;
    }
    if (last?.type === "text" && typeof last.value === "string" && /\s$/.test(last.value)) {
      canonical = false;
    }
  }
  return { mask, hasInlineMarkup, canonical };
}

function hasMdastNodeType(node: unknown, targetType: string): boolean {
  if (!node || typeof node !== "object") return false;
  const record = node as { type?: unknown; children?: unknown[] };
  if (record.type === targetType) return true;
  if (Array.isArray(record.children)) {
    return record.children.some((child) => hasMdastNodeType(child, targetType));
  }
  return false;
}

function hasLiteralFallbackNode(node: unknown, schema: Schema): boolean {
  if (!node || typeof node !== "object") return false;
  const record = node as { type?: unknown; children?: unknown[] };
  if (
    record.type === "html" ||
    record.type === "footnoteDefinition" ||
    record.type === "footnoteReference" ||
    (record.type === "commentBlock" && !schema.nodes.comment_block) ||
    (record.type === "inlineComment" && !schema.marks.inline_comment)
  ) {
    return true;
  }
  if (Array.isArray(record.children)) {
    return record.children.some((child) => hasLiteralFallbackNode(child, schema));
  }
  return false;
}

function sameMdast(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b)) return false;
    const left = coalesceAdjacentText(a);
    const right = coalesceAdjacentText(b);
    if (left.length !== right.length) return false;
    for (let i = 0; i < left.length; i++) {
      if (!sameMdast(left[i], right[i])) return false;
    }
    return true;
  }
  if (typeof a !== "object") return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key of Object.keys(left)) {
    if (IGNORED_AST_KEYS.has(key)) continue;
    if (!Object.hasOwn(right, key) || !sameMdast(left[key], right[key])) return false;
  }
  for (const key of Object.keys(right)) {
    if (IGNORED_AST_KEYS.has(key)) continue;
    if (!Object.hasOwn(left, key)) return false;
  }
  return true;
}

function coalesceAdjacentText(nodes: readonly unknown[]): readonly unknown[] {
  let hasAdjacent = false;
  for (let i = 1; i < nodes.length; i++) {
    if (isPlainTextNode(nodes[i - 1]) && isPlainTextNode(nodes[i])) {
      hasAdjacent = true;
      break;
    }
  }
  if (!hasAdjacent) return nodes;
  const out: unknown[] = [];
  for (const node of nodes) {
    const prev = out.at(-1);
    if (isPlainTextNode(prev) && isPlainTextNode(node)) {
      out[out.length - 1] = { type: "text", value: prev.value + node.value };
    } else {
      out.push(node);
    }
  }
  return out;
}

function isPlainTextNode(node: unknown): node is { type: "text"; value: string } {
  if (!node || typeof node !== "object") return false;
  const record = node as Record<string, unknown>;
  return record.type === "text" && typeof record.value === "string";
}

function prefixListItem(value: string): string {
  return value
    .split("\n")
    .map((line, index) => (index === 0 ? `- ${line}` : line === "" ? "" : `  ${line}`))
    .join("\n");
}

function unwrapListItem(tree: MdastRoot): MdastRoot | null {
  if (tree.children.length !== 1) return null;
  const list = tree.children[0] as { type?: unknown; children?: unknown[] };
  if (list?.type !== "list" || !Array.isArray(list.children) || list.children.length !== 1) {
    return null;
  }
  const item = list.children[0] as {
    type?: unknown;
    checked?: unknown;
    children?: MdastRoot["children"];
  };
  if (item?.type !== "listItem" || item.checked !== null || !Array.isArray(item.children)) {
    return null;
  }
  return { type: "root", children: item.children };
}

const UNSAFE_GLOBAL_MINIMAL = /[\\<{}]/;
const UNSAFE_BRACKET_SYNTAX = /!\[|\][([:]/;
const UNSAFE_ENTITY_SYNTAX = /&[#A-Za-z][A-Za-z0-9#]*;/;
const LIST_ITEM_LEADING_BRACKET = /^[ \t]*\[/;

/**
 * Conservative zero-parse fast path: returns true only when the serialized minimal
 * output cannot activate any Markdown, GFM, or MDX syntax construct that differs
 * from full escaping. Any ambiguity returns false and routes through parser verification.
 * It knows only the syntax of the codecs' own remark plugins; a serializing codec that
 * adds a plugin whose syntax a relaxed character can open must extend these checks.
 */
function isProvablySafeMinimal(
  minimal: string,
  inListItem: boolean,
  mask: number,
  hasInlineMarkup: boolean,
): boolean {
  const nl = minimal.indexOf("\n");
  if (nl !== -1 && nl !== minimal.length - 1) return false;
  if (UNSAFE_GLOBAL_MINIMAL.test(minimal)) return false;
  // Bare GFM autolinks can swallow adjacent inline marks (e.g. https://x/**b**).
  if ((mask & RELAX_AUTOLINK) !== 0 && hasInlineMarkup) return false;
  if ((mask & RELAX_BRACKET) !== 0) {
    if (UNSAFE_BRACKET_SYNTAX.test(minimal)) return false;
    if (inListItem && LIST_ITEM_LEADING_BRACKET.test(minimal)) return false;
  }
  // Guard against HTML entities (both literal and serializer-emitted like &#x20; / &#xA;
  // that can be swallowed un-decoded into an adjacent bare GFM autolink).
  if (UNSAFE_ENTITY_SYNTAX.test(minimal)) return false;

  const checkStars = (mask & RELAX_STAR) !== 0;
  const checkTildes = (mask & RELAX_TILDE) !== 0;
  const checkTicks = (mask & RELAX_TICK) !== 0;
  const checkUnders = (mask & RELAX_UNDER) !== 0;
  if (!checkStars && !checkTildes && !checkTicks && !checkUnders) return true;

  let stars = 0;
  let tildes = 0;
  let closingTildes = 0;
  let ticks = 0;
  let nonIntraUnderscores = 0;
  for (let i = 0; i < minimal.length; i++) {
    const code = minimal.charCodeAt(i);
    if (checkStars && code === 42 /* * */) {
      if (++stars > 1) return false;
    } else if (checkTildes && code === 126 /* ~ */) {
      tildes++;
      const prev = i > 0 ? minimal.charCodeAt(i - 1) : 32;
      if (prev !== 32 && prev !== 9) closingTildes++;
      if (tildes > 1 && closingTildes > 0) return false;
    } else if (checkTicks && code === 96 /* ` */) {
      if (++ticks > 1) return false;
    } else if (checkUnders && code === 95 /* _ */) {
      const intra =
        i > 0 &&
        i + 1 < minimal.length &&
        isAsciiAlnum(minimal.charCodeAt(i - 1)) &&
        isAsciiAlnum(minimal.charCodeAt(i + 1));
      if (!intra && ++nonIntraUnderscores > 1) return false;
    }
  }
  return true;
}

function isAsciiAlnum(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}
