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

  const baseTextHandler = options.export ? exportText : defaultHandlers.text;
  const parseProcessor = markdownParser(remarkPlugins);
  const stringifyProcessor = unified()
    .use(remarkStringify, {
      ...MARKDOWN_STRINGIFY_OPTIONS,
      handlers: {
        ...attentionHandlers,
        ...(options.export ? { text: exportText } : {}),
      },
    })
    .use(remarkGfm)
    .use(remarkPlugins);
  const minimalStringifyProcessor = unified()
    .use(remarkStringify, {
      ...MARKDOWN_STRINGIFY_OPTIONS,
      handlers: {
        ...attentionHandlers,
        text: minimalTextHandler(baseTextHandler),
      },
    })
    .use(remarkGfm)
    .use(remarkPlugins);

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
  const stringifyFull = (root: MdastRoot): string =>
    stringifyProcessor.stringify(root as Parameters<typeof stringifyProcessor.stringify>[0]);
  const stringifyMinimal = (root: MdastRoot): string =>
    minimalStringifyProcessor.stringify(
      root as Parameters<typeof minimalStringifyProcessor.stringify>[0],
    );
  const stringifyMarkdown = (
    root: MdastRoot,
    stringifyOptions?: { inListItem?: boolean },
  ): string => {
    if (!hasRelaxedCandidate(root)) return stringifyFull(root);
    const minimal = stringifyMinimal(root);
    const full = stringifyFull(root);
    if (minimal === full) return minimal;
    const sample = stringifyOptions?.inListItem ? prefixListItem : identity;
    try {
      if (sameMdast(parseMarkdown(sample(minimal)), parseMarkdown(sample(full)))) {
        return minimal;
      }
    } catch {
      // Minimal escaping that triggers a parse error (e.g. MDX) falls back to full escaping.
    }
    return full;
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
      if (
        hasFrontmatter &&
        (entries.length === 1 ||
          (entries.length === 2 && entries[1].body === EMPTY_PARAGRAPH_SENTINEL))
      ) {
        return `${entries[0].body}\n\n`;
      }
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

const RELAXED_PHRASING_CHARS = new Set(["*", "_", "~", "[", "!", "(", "&", "`", "@", ".", ":"]);
const RELAXED_AT_BREAK_CHARS = new Set(["[", "_", "~"]);
const RELAXED_CANDIDATE = /[*_~[`@&]|!$|www\.|[ps]:\/|(?:^|\])\(/i;
const IGNORED_AST_KEYS = new Set(["position", "estree"]);

function minimalTextHandler(baseText: Handle): Handle {
  const filteredByState = new WeakMap<object, Unsafe[]>();
  return (node, parent, state, info) => {
    let minimal = filteredByState.get(state);
    if (!minimal) {
      minimal = filterMinimalUnsafe(state.unsafe);
      filteredByState.set(state, minimal);
    }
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

function hasRelaxedCandidate(node: unknown): boolean {
  if (!node || typeof node !== "object") return false;
  const record = node as { type?: unknown; value?: unknown; children?: unknown[] };
  if (record.type === "text" && typeof record.value === "string") {
    return RELAXED_CANDIDATE.test(record.value);
  }
  if (Array.isArray(record.children)) {
    for (const child of record.children) {
      if (hasRelaxedCandidate(child)) return true;
    }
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

function identity(value: string): string {
  return value;
}
