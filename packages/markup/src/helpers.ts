import type { Mark, Node as PMNode } from "prosemirror-model";

import type {
  JsonValue,
  MdastBlock,
  MdastBlockquote,
  MdastBreak,
  MdastImage,
  MdastInline,
  MdastInlineComment,
  MdastJsxFlow,
  MdastJsxText,
  MdastLink,
  MdastList,
  MdastParagraph,
  MdastRoot,
  MdastText,
  MdxJsxAttribute,
  MdxJsxAttributeValueExpression,
} from "./ast.js";
import {
  builtInComponents,
  type ComponentRegistry,
  type ComponentSpec,
  type PropSpec,
} from "./components.js";
import { type FlatBlock, flattenSources, type Source, withNesting } from "./flatten.js";
import { HARD_BREAK_TAG } from "./markdown/blocks/hard-break.js";
import { imageHtmlTag, imageWireAttributes } from "./markdown/blocks/image-html.js";
import { referenceToMdast } from "./markdown/blocks/reference.js";
import { commentSyntax, EMPTY_INLINE_COMMENT_PLACEHOLDER } from "./markdown/comment-syntax.js";
import { sourceRange, textSourceRange } from "./presentation-source-map.js";
import { getRuntime } from "./runtime.js";
import type { MarkCodec, ParseContext, SerializeContext, SourceRange } from "./types.js";

export type {
  JsonValue,
  MdastBlock,
  MdastBlockquote,
  MdastCode,
  MdastHeading,
  MdastImage,
  MdastInline,
  MdastJsxFlow,
  MdastJsxText,
  MdastLink,
  MdastList,
  MdastListItem,
  MdastParagraph,
  MdastRoot,
  MdastTable,
  MdastTableCell,
  MdastThematicBreak,
  MdxJsxAttribute,
} from "./ast.js";

export const EMPTY_PARAGRAPH_SENTINEL = "\u00a0";

export function stringifyBlock(ctx: SerializeContext, block: MdastBlock): string {
  return getRuntime(ctx).stringifyMarkdown({ type: "root", children: [block] }, ctx.leadsListItem);
}

export function pmBlockChildrenToMdast(node: PMNode, ctx: SerializeContext): MdastBlock[] {
  const runtime = getRuntime(ctx);
  const blocks: PMNode[] = [];
  node.forEach((child) => {
    blocks.push(child);
  });
  return parseWithOpaqueHtmlTables(runtime.serializeSequence(blocks, ctx), runtime.parseMarkdown)
    .children;
}

/**
 * Keep canonical HTML tables opaque while container codecs reparse their
 * serialized children into mdast. Interior `<p>`, `<thead>`, and nested table
 * tags otherwise split one raw-HTML block into several Markdown blocks.
 */
function parseWithOpaqueHtmlTables(
  serialized: string,
  parseMarkdown: (content: string) => MdastRoot,
): MdastRoot {
  if (!serialized.includes("<table>")) return parseMarkdown(serialized);

  const lines = serialized.split("\n");
  const tables = new Map<string, string>();
  const protectedLines: string[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const opening = line.indexOf("<table>");
    if (opening === -1) {
      protectedLines.push(line);
      continue;
    }

    const prefix = line.slice(0, opening);
    const tableLines: string[] = [];
    let depth = 0;
    let end = index;
    for (; end < lines.length; end++) {
      const candidate = lines[end] ?? "";
      for (const tag of candidate.matchAll(/<\/?table>/g)) {
        depth += tag[0].startsWith("</") ? -1 : 1;
      }
      tableLines.push(candidate.startsWith(prefix) ? candidate.slice(prefix.length) : candidate);
      if (depth === 0) break;
    }
    if (depth !== 0) return parseMarkdown(serialized);

    let tokenIndex = tables.size;
    let name = `MeridianOpaqueTable${tokenIndex}`;
    while (serialized.includes(name)) {
      name = `MeridianOpaqueTable${++tokenIndex}`;
    }
    tables.set(name, tableLines.join("\n"));
    protectedLines.push(`${prefix}<${name} />`);
    index = end;
  }

  const root = parseMarkdown(protectedLines.join("\n"));
  restoreOpaqueTables(root, tables);
  return root;
}

function restoreOpaqueTables(node: unknown, tables: ReadonlyMap<string, string>): void {
  const record = node as { children?: unknown[] };
  if (!Array.isArray(record.children)) return;
  record.children = record.children.map((child) => {
    const value = child as { type?: unknown; name?: unknown; value?: unknown };
    const htmlName =
      value.type === "html" && typeof value.value === "string"
        ? value.value.trim().match(/^<([A-Za-z0-9]+)\s*\/>$/)?.[1]
        : undefined;
    const name =
      value.type === "mdxJsxFlowElement" && typeof value.name === "string" ? value.name : htmlName;
    const table = name ? tables.get(name) : undefined;
    if (table !== undefined) return { type: "html", value: table };
    restoreOpaqueTables(child, tables);
    return child;
  });
}

export function parseBlockAst(ast: unknown, ctx: ParseContext): PMNode | null {
  const runtime = getRuntime(ctx);
  for (const codec of runtime.blocks) {
    const parsed = codec.parse(ast, ctx);
    if (parsed) return asBlockNode(parsed, ctx);
  }
  return rawTextParagraph(rawTextForAst(ast, ctx), ctx);
}

export function mdastSources(children: readonly MdastBlock[]): Array<Source<MdastBlock>> {
  return children.map((child): Source<MdastBlock> => {
    if (child.type === "blockquote") {
      return { type: "quote", children: mdastSources((child as MdastBlockquote).children) };
    }
    if (child.type !== "list") return { type: "leaf", value: child };
    const list = child as MdastList;
    return {
      type: "list",
      ordered: list.ordered,
      start: list.start ?? null,
      spread: list.spread,
      items: list.children.map((item) => ({
        checked: item.checked ?? null,
        children: mdastSources(item.children),
      })),
    };
  });
}

export function flattenMdast(children: readonly MdastBlock[]): Array<FlatBlock<MdastBlock>> {
  return flattenSources(mdastSources(children));
}

export function parseFlatBlock(block: FlatBlock<MdastBlock>, ctx: ParseContext): PMNode | null {
  const node =
    block.value === null ? ctx.schema.node("paragraph") : parseBlockAst(block.value, ctx);
  return node && withNesting(node, block);
}

export function parseBlockChildren(children: readonly MdastBlock[], ctx: ParseContext): PMNode[] {
  const out = flattenMdast(children)
    .map((block) => parseFlatBlock(block, ctx))
    .filter((node): node is PMNode => node !== null);
  return out.length > 0 ? out : [ctx.schema.node("paragraph")];
}

function asBlockNode(node: PMNode, ctx: ParseContext): PMNode {
  return node.isInline ? ctx.schema.node("paragraph", null, [node]) : node;
}

export function parseRecognizedBlockAst(
  ast: unknown,
  ctx: ParseContext,
  excludedCodecNames: ReadonlySet<string> = new Set(),
): PMNode | null {
  const runtime = getRuntime(ctx);
  for (const codec of runtime.blocks) {
    if (excludedCodecNames.has(codec.name)) continue;
    const parsed = codec.parse(ast, ctx);
    if (parsed) return asBlockNode(parsed, ctx);
  }
  return null;
}

export function inlineContentToMdast(node: PMNode, ctx: SerializeContext): MdastInline[] {
  const isHeading = node.type.name === "paragraph" && node.attrs.level !== null;
  const tokens: InlineToken[] = [];
  node.forEach((child) => {
    switch (child.type.name) {
      case "text": {
        const commentMark = child.marks.find((mark) => mark.type.name === "inline_comment");
        if (commentMark) {
          tokens.push({
            type: "inlineComment",
            syntax: commentSyntax(commentMark.attrs.syntax),
            value: (child.text ?? "").replaceAll(EMPTY_INLINE_COMMENT_PLACEHOLDER, ""),
            marks: [],
          });
          break;
        }
        tokens.push({ type: "text", value: child.text ?? "", marks: child.marks });
        break;
      }
      case "hard_break":
        if (isHeading) {
          ensureBlockCodecRegistered("hard_break", ctx);
          tokens.push({ type: "html", value: HARD_BREAK_TAG, marks: child.marks });
        } else {
          tokens.push({ type: "break", marks: child.marks });
        }
        break;
      case "image": {
        ensureBlockCodecRegistered("image", ctx);
        const image = imageWireAttributes(child, ctx);
        if (image.width !== null) {
          tokens.push({ type: "html", value: imageHtmlTag(image), marks: child.marks });
          break;
        }
        tokens.push({
          type: "image",
          url: image.url,
          alt: image.alt,
          title: image.title,
          marks: child.marks,
        });
        break;
      }
      case "reference": {
        ensureBlockCodecRegistered("reference", ctx);
        const hasCode = child.marks.some((mark) => mark.type.name === "code");
        const mdast = referenceToMdast(child, ctx, { inlineCode: hasCode });
        const marks =
          mdast.type === "link" && hasCode
            ? child.marks.filter((mark) => mark.type.name !== "code")
            : child.marks;
        tokens.push({ ...mdast, marks } as InlineToken);
        break;
      }
      default:
        throw new Error(`pm->mdast: unsupported inline node "${child.type.name}"`);
    }
  });
  // A hard break ending the text has no Markdown spelling (`\` there is a
  // literal backslash), so it escalates to the tag, as a sized picture does,
  // and so does every break before it: remark writes a `\` break followed by
  // raw HTML as a literal backslash.
  for (let index = tokens.length - 1; tokens[index]?.type === "break"; index--) {
    ensureBlockCodecRegistered("hard_break", ctx);
    tokens[index] = { type: "html", value: HARD_BREAK_TAG, marks: [] };
  }
  const mdast = trimInsignificantLineWhitespace(inlineTokensToMdast(tokens, ctx));
  for (let index = mdast.length - 1; mdast[index]?.type === "break"; index--) {
    ensureBlockCodecRegistered("hard_break", ctx);
    mdast[index] = { type: "html", value: HARD_BREAK_TAG };
  }
  return mdast;
}

function isLineBreakInline(node: MdastInline): boolean {
  return (
    node.type === "break" ||
    (node.type === "html" && typeof node.value === "string" && node.value === HARD_BREAK_TAG)
  );
}

function trimInternalNewlineWhitespace(node: MdastInline): void {
  if (node.type === "text" && typeof node.value === "string") {
    if (node.value.includes("\n")) {
      node.value = node.value.replace(/[ \t]+(?=\r?\n)/g, "").replace(/(\r?\n) +/g, "$1");
    }
    return;
  }
  if (
    (node.type === "strong" ||
      node.type === "emphasis" ||
      node.type === "delete" ||
      node.type === "link") &&
    Array.isArray(node.children)
  ) {
    for (const child of node.children) trimInternalNewlineWhitespace(child as MdastInline);
  }
}

/**
 * CommonMark treats leading ASCII spaces and trailing spaces/tabs on a line as
 * insignificant; without trimming them here, `mdast-util-to-markdown` encodes
 * them as `&#x20;` / `&#x9;`. Leading tabs stay so prose tab indentation round-trips.
 */
function trimInsignificantLineWhitespace(nodes: MdastInline[]): MdastInline[] {
  const out: MdastInline[] = [];
  let atLineStart = true;

  const trimTrailing = () => {
    while (out.length > 0) {
      const last = out[out.length - 1];
      if (last.type !== "text" || typeof last.value !== "string") break;
      const trimmed = last.value.replace(/[ \t]+$/, "");
      if (trimmed.length > 0) {
        last.value = trimmed;
        break;
      }
      out.pop();
    }
  };

  for (const node of nodes) {
    trimInternalNewlineWhitespace(node);
    if (isLineBreakInline(node)) {
      trimTrailing();
      out.push(node);
      atLineStart = true;
      continue;
    }
    if (node.type === "text" && typeof node.value === "string") {
      let value = node.value;
      if (atLineStart) value = value.replace(/^ +/, "");
      if (value.startsWith("\n") || value.startsWith("\r\n")) trimTrailing();
      if (value.length === 0) continue;
      node.value = value;
      out.push(node);
      atLineStart = value.endsWith("\n");
      continue;
    }
    out.push(node);
    atLineStart = false;
  }

  trimTrailing();
  return out;
}

export function parseInlineChildren(
  children: readonly MdastInline[],
  ctx: ParseContext,
  activeMarks: readonly Mark[] = [],
  linkSource: SourceRange | null = null,
): PMNode[] {
  const out: PMNode[] = [];
  for (const child of children) {
    switch (child.type) {
      case "text": {
        const value = typeof child.value === "string" ? child.value : "";
        if (value.length > 0) {
          const node = ctx.schema.text(value, activeMarks);
          out.push(node);
          getRuntime(ctx).inlineOrigins?.push({
            node,
            source: textSourceRange(child, getRuntime(ctx).source, value),
            link: linkSource,
          });
        }
        break;
      }
      case "inlineComment": {
        const markType = ctx.schema.marks.inline_comment;
        if (!markType) {
          const raw = rawTextForAst(child, ctx);
          if (raw.length > 0) out.push(ctx.schema.text(raw, activeMarks));
          break;
        }
        const value = typeof child.value === "string" ? child.value : "";
        const mark = markType.create({ syntax: commentSyntax(child.syntax) });
        out.push(
          ctx.schema.text(value.length > 0 ? value : EMPTY_INLINE_COMMENT_PLACEHOLDER, [mark]),
        );
        break;
      }
      case "break":
        out.push(ctx.schema.node("hard_break"));
        break;
      case "image": {
        const image = parseInlineAtom(child, ctx);
        if (image) out.push(image);
        break;
      }
      default: {
        // A raw `<br>` or `<img>` tag: pure Markdown hands it over as `html`,
        // MDX as a parsed JSX element, and the break and image codecs read both.
        const atom = parseInlineAtom(child, ctx);
        if (atom) {
          let markedAtom = atom;
          if (atom.type.name === "reference" && activeMarks.length > 0) {
            let marks = atom.marks;
            for (const mark of activeMarks) {
              if (mark.type.name !== "link") marks = mark.addToSet(marks);
            }
            markedAtom = atom.mark(marks);
          }
          out.push(markedAtom);
          if (markedAtom.type.name === "reference") {
            getRuntime(ctx).inlineOrigins?.push({
              node: markedAtom,
              source: null,
              link: sourceRange(child),
            });
          }
          break;
        }
        const marked = addRegisteredMark(activeMarks, child, ctx);
        if (marked) {
          const value = inlineCodeValue(child);
          if (value !== null) {
            if (value.length > 0) {
              const node = ctx.schema.text(value, marked);
              out.push(node);
              getRuntime(ctx).inlineOrigins?.push({ node, source: null, link: linkSource });
            }
          } else {
            out.push(
              ...parseInlineChildren(
                inlineChildrenOf(child),
                ctx,
                marked,
                child.type === "link" ? sourceRange(child) : linkSource,
              ),
            );
          }
          break;
        }
        const raw = rawTextForAst(child, ctx);
        if (raw.length > 0) out.push(ctx.schema.text(raw, activeMarks));
        break;
      }
    }
  }
  return out;
}

export function isSentinelParagraph(node: MdastParagraph): boolean {
  return node.children.every(
    (child) =>
      child.type === "text" && typeof child.value === "string" && /^\s*$/.test(child.value),
  );
}

export function rawTextParagraph(text: string, ctx: ParseContext): PMNode | null {
  if (text.length === 0) return ctx.schema.node("paragraph");
  return ctx.schema.node("paragraph", null, [ctx.schema.text(text)]);
}

export function rawTextForAst(ast: unknown, ctx: ParseContext): string {
  const runtime = getRuntime(ctx);
  const position = asRecord(ast)?.position;
  const start = asRecord(asRecord(position)?.start)?.offset;
  const end = asRecord(asRecord(position)?.end)?.offset;
  if (typeof start === "number" && typeof end === "number") {
    return runtime.source.slice(start, end);
  }
  const value = asRecord(ast)?.value;
  if (typeof value === "string") return value;
  return "";
}

export function isMdxJsxFlowElement(ast: unknown): ast is MdastJsxFlow {
  return asRecord(ast)?.type === "mdxJsxFlowElement";
}

export function isMdxJsxTextElement(ast: unknown): ast is MdastJsxText {
  return asRecord(ast)?.type === "mdxJsxTextElement";
}

export function isParagraph(ast: unknown): ast is MdastParagraph {
  return asRecord(ast)?.type === "paragraph" && Array.isArray(asRecord(ast)?.children);
}

export function singleTextJsxChild(ast: unknown): MdastJsxText | null {
  if (!isParagraph(ast) || ast.children.length !== 1) return null;
  const only = ast.children[0];
  return isMdxJsxTextElement(only) ? only : null;
}

export function jsxAttributesFromProps(props: Record<string, unknown>): MdxJsxAttribute[] {
  return Object.keys(props)
    .sort((a, b) => a.localeCompare(b))
    .map((name) => jsxAttribute(name, props[name]));
}

export function jsxAttribute(name: string, value: unknown): MdxJsxAttribute {
  if (typeof value === "string") {
    if (!needsJsonStringAttribute(value)) {
      return { type: "mdxJsxAttribute", name, value };
    }
    return {
      type: "mdxJsxAttribute",
      name,
      value: {
        type: "mdxJsxAttributeValueExpression",
        value: jsonLiteral(value),
      },
    };
  }
  if (!isJsonValue(value)) {
    throw new Error(`JSX prop "${name}" is not JSON-serializable`);
  }
  return {
    type: "mdxJsxAttribute",
    name,
    value: { type: "mdxJsxAttributeValueExpression", value: jsonLiteral(value) },
  };
}

function needsJsonStringAttribute(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      codePoint === 0x26 ||
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      codePoint === 0x2028 ||
      codePoint === 0x2029
    ) {
      return true;
    }
  }
  return false;
}

function jsonLiteral(value: JsonValue): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("JSON value did not serialize");

  let literal = "";
  for (const character of serialized) {
    const codePoint = character.codePointAt(0) ?? 0;
    literal +=
      codePoint === 0x3c ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      codePoint === 0x2028 ||
      codePoint === 0x2029
        ? `\\u${codePoint.toString(16).padStart(4, "0")}`
        : character;
  }
  return literal;
}

export function parseComponentProps(
  componentName: string,
  attributes: readonly MdxJsxAttribute[] | undefined,
  spec?: ComponentSpec,
): { ok: true; props: Record<string, JsonValue> } | { ok: false; reason: string } {
  const props: Record<string, JsonValue> = {};
  for (const attr of attributes ?? []) {
    if (attr.type === "mdxJsxExpressionAttribute" || attr.type === "mdxJsxSpreadAttribute") {
      return { ok: false, reason: `${componentName}: spread/expression attrs forbidden` };
    }
    if (attr.value === null) {
      return {
        ok: false,
        reason: `${componentName}: boolean/shorthand attribute "${attr.name}" forbidden`,
      };
    }
    const value = parseAttributeValue(attr.value);
    if (!value.ok) return { ok: false, reason: `${componentName}.${attr.name}: ${value.reason}` };
    props[attr.name] = value.value;
  }

  if (!spec) return { ok: true, props };

  for (const propName of Object.keys(props)) {
    if (!Object.hasOwn(spec.props, propName)) {
      return { ok: false, reason: `${componentName}: unknown prop "${propName}"` };
    }
  }

  for (const [propName, propSpec] of Object.entries(spec.props)) {
    if (!Object.hasOwn(props, propName)) {
      if (propSpec.required)
        return { ok: false, reason: `${componentName}: missing prop "${propName}"` };
      if (Object.hasOwn(propSpec, "default")) {
        if (!isJsonValue(propSpec.default)) {
          return {
            ok: false,
            reason: `${componentName}.${propName}: default is not JSON-serializable`,
          };
        }
        props[propName] = propSpec.default;
      }
      continue;
    }
    if (!propMatchesSpec(props[propName], propSpec)) {
      return { ok: false, reason: `${componentName}.${propName}: expected ${propSpec.type}` };
    }
  }

  return { ok: true, props };
}

export function registeredComponent(
  components: ComponentRegistry | undefined,
  name: string | null,
): ComponentSpec | null {
  if (!name || Object.hasOwn(builtInComponents, name)) return null;
  return components?.[name] ?? null;
}

export function invalidJsxFallback(ast: unknown, ctx: ParseContext): PMNode | null {
  const raw = rawTextForAst(ast, ctx);
  if (/\n\s*\n/.test(raw)) {
    return ctx.schema.node(
      "code_block",
      { language: "mdx" },
      raw.length > 0 ? [ctx.schema.text(raw)] : [],
    );
  }
  return rawTextParagraph(raw, ctx);
}

export function isJsonValue(value: unknown): value is JsonValue {
  if (value === null) return true;
  if (["string", "number", "boolean"].includes(typeof value))
    return Number.isFinite(value as number) || typeof value !== "number";
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (isPlainObject(value)) return Object.values(value).every(isJsonValue);
  return false;
}

export function demoteAutolinks(tree: MdastRoot, source: string): MdastRoot {
  visitChildren(tree, (node, idx, parent) => {
    const record = asRecord(node);
    if (record?.type !== "link" || idx === null || !parent) return;
    const position = asRecord(record.position);
    const offset = asRecord(position?.start)?.offset;
    if (
      typeof offset !== "number" ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset >= source.length
    )
      return;
    if (source[offset] === "[" || source[offset] === "<") return;
    const children = record.children;
    if (!Array.isArray(children) || children.length !== 1) return;
    const text = asRecord(children[0]);
    if (text?.type === "text" && typeof text.value === "string") {
      parent.children[idx] = children[0];
    }
  });
  return tree;
}

function inlineChildrenOf(node: MdastInline): MdastInline[] {
  const children = asRecord(node)?.children;
  return Array.isArray(children) ? (children as MdastInline[]) : [];
}

type InlineToken =
  | (MdastText & { marks: readonly Mark[] })
  | (MdastBreak & { marks: readonly Mark[] })
  | (MdastImage & { marks: readonly Mark[] })
  | (MdastLink & { marks: readonly Mark[] })
  | (MdastInlineComment & { marks: readonly Mark[] })
  | { type: "html"; value: string; marks: readonly Mark[] };

const EDGE_TRIM_MARKS = new Set(["strong", "em", "strike"]);

function trimEdgeWhitespace(group: InlineToken[]): {
  leading: InlineToken[];
  core: InlineToken[];
  trailing: InlineToken[];
} {
  const core = [...group];
  const leading: InlineToken[] = [];
  while (core.length > 0 && core[0].type === "text") {
    const match = core[0].value.match(/^[ \t]+/);
    if (!match) break;
    if (match[0].length === core[0].value.length) {
      leading.push(core.shift() as InlineToken);
    } else {
      leading.push({ ...core[0], value: match[0] });
      core[0] = { ...core[0], value: core[0].value.slice(match[0].length) };
      break;
    }
  }
  const trailing: InlineToken[] = [];
  while (core.length > 0) {
    const last = core[core.length - 1];
    if (last.type !== "text") break;
    const match = last.value.match(/[ \t]+$/);
    if (!match) break;
    if (match[0].length === last.value.length) {
      trailing.unshift(core.pop() as InlineToken);
    } else {
      trailing.unshift({ ...last, value: match[0] });
      core[core.length - 1] = { ...last, value: last.value.slice(0, -match[0].length) };
      break;
    }
  }
  return { leading, core, trailing };
}

function inlineTokensToMdast(tokens: readonly InlineToken[], ctx: SerializeContext): MdastInline[] {
  const out: MdastInline[] = [];
  const { markMap } = getRuntime(ctx);

  for (let index = 0; index < tokens.length; ) {
    const token = tokens[index];
    const wrapper = firstMark(token.marks, markMap);
    if (!wrapper) {
      out.push(tokenToMdast(token));
      index++;
      continue;
    }

    const { mark, serialize } = wrapper;
    const group: InlineToken[] = [];
    while (index < tokens.length && hasMark(tokens[index], mark)) {
      const next = tokens[index];
      if (
        mark.type.name === "code" &&
        next.marks.some(
          (other) => other.type.name !== "code" && markMap.get(other.type.name)?.serialize,
        )
      ) {
        break;
      }
      group.push(withoutMark(next, mark));
      index++;
    }

    if (EDGE_TRIM_MARKS.has(mark.type.name)) {
      const { leading, core, trailing } = trimEdgeWhitespace(group);
      if (leading.length > 0) out.push(...inlineTokensToMdast(leading, ctx));
      if (core.length > 0) out.push(...serialize(inlineTokensToMdast(core, ctx), mark.attrs, ctx));
      if (trailing.length > 0) out.push(...inlineTokensToMdast(trailing, ctx));
    } else {
      out.push(...serialize(inlineTokensToMdast(group, ctx), mark.attrs, ctx));
    }
  }

  return out;
}

function firstMark(marks: readonly Mark[], markMap: ReturnType<typeof getRuntime>["markMap"]) {
  let code: { mark: Mark; serialize: NonNullable<MarkCodec["serialize"]> } | undefined;
  for (const mark of marks) {
    const serialize = markMap.get(mark.type.name)?.serialize;
    if (!serialize) continue;
    if (mark.type.name !== "code") return { mark, serialize };
    // Code spans are literal text, so all other wire marks must wrap them.
    code = { mark, serialize };
  }
  return code;
}

function hasMark(token: InlineToken, mark: Mark): boolean {
  return token.marks.some((candidate) => candidate.eq(mark));
}

function withoutMark<T extends InlineToken>(token: T, mark: Mark): T {
  return { ...token, marks: token.marks.filter((candidate) => !candidate.eq(mark)) } as T;
}

function tokenToMdast(token: InlineToken): MdastInline {
  const { marks: _marks, ...ast } = token;
  return ast;
}

function addRegisteredMark(
  activeMarks: readonly Mark[],
  ast: unknown,
  ctx: ParseContext,
): readonly Mark[] | null {
  const runtime = getRuntime(ctx);
  for (const codec of runtime.markMap.values()) {
    const attrs = codec.parse(ast, ctx);
    if (attrs === null) continue;
    const markType = ctx.schema.marks[codec.name];
    if (!markType) throw new Error(`schema missing mark "${codec.name}"`);
    return markType.create(attrs).addToSet([...activeMarks]);
  }
  return null;
}

const INLINE_ATOM_CODECS = ["hard_break", "image", "reference"] as const;

function parseInlineAtom(ast: unknown, ctx: ParseContext): PMNode | null {
  const blockMap = getRuntime(ctx).blockMap;
  for (const name of INLINE_ATOM_CODECS) {
    const codec = blockMap.get(name);
    if (!codec) throw new Error(`mdast->pm: missing "${name}" codec`);
    const parsed = codec.parse(ast, ctx);
    if (parsed) return parsed;
  }
  return null;
}

function ensureBlockCodecRegistered(name: string, ctx: SerializeContext): void {
  if (!getRuntime(ctx).blockMap.has(name)) {
    throw new Error(`pm->mdast: missing block codec "${name}"`);
  }
}

function inlineCodeValue(ast: unknown): string | null {
  const record = asRecord(ast);
  if (record?.type !== "inlineCode") return null;
  return typeof record.value === "string" ? record.value : "";
}

function parseAttributeValue(
  value: string | MdxJsxAttributeValueExpression,
): { ok: true; value: JsonValue } | { ok: false; reason: string } {
  if (typeof value === "string") return { ok: true, value };
  const estreeValue = value.data?.estree ? jsonFromEstree(value.data.estree) : undefined;
  if (estreeValue !== undefined) return { ok: true, value: estreeValue };
  try {
    const parsed = JSON.parse(value.value) as unknown;
    if (!isJsonValue(parsed)) return { ok: false, reason: "expression is not JSON-serializable" };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, reason: "expression is not a JSON literal" };
  }
}

function jsonFromEstree(program: unknown): JsonValue | undefined {
  const body = asRecord(program)?.body;
  if (!Array.isArray(body) || body.length !== 1) return undefined;
  const statement = asRecord(body[0]);
  if (statement?.type !== "ExpressionStatement") return undefined;
  return jsonFromExpression(statement.expression);
}

function jsonFromExpression(expression: unknown): JsonValue | undefined {
  const node = asRecord(expression);
  if (!node) return undefined;
  switch (node.type) {
    case "Literal":
      return isJsonValue(node.value) ? node.value : undefined;
    case "UnaryExpression": {
      const operator = node.operator;
      const argument = jsonFromExpression(node.argument);
      if (typeof argument !== "number") return undefined;
      if (operator === "-") return -argument;
      if (operator === "+") return argument;
      return undefined;
    }
    case "ArrayExpression": {
      const elements = node.elements;
      if (!Array.isArray(elements)) return undefined;
      const out: JsonValue[] = [];
      for (const element of elements) {
        if (element === null) return undefined;
        const parsed = jsonFromExpression(element);
        if (parsed === undefined) return undefined;
        out.push(parsed);
      }
      return out;
    }
    case "ObjectExpression": {
      const properties = node.properties;
      if (!Array.isArray(properties)) return undefined;
      const out: Record<string, JsonValue> = {};
      for (const property of properties) {
        const prop = asRecord(property);
        if (prop?.type !== "Property" || prop.kind !== "init" || prop.method === true) {
          return undefined;
        }
        const key = propertyKey(prop.key, prop.computed === true);
        if (key === null) return undefined;
        const parsed = jsonFromExpression(prop.value);
        if (parsed === undefined) return undefined;
        out[key] = parsed;
      }
      return out;
    }
    case "TemplateLiteral": {
      const expressions = node.expressions;
      const quasis = node.quasis;
      if (
        !Array.isArray(expressions) ||
        expressions.length > 0 ||
        !Array.isArray(quasis) ||
        quasis.length !== 1
      ) {
        return undefined;
      }
      const cooked = asRecord(asRecord(quasis[0])?.value)?.cooked;
      return typeof cooked === "string" ? cooked : undefined;
    }
    default:
      return undefined;
  }
}

function propertyKey(key: unknown, computed: boolean): string | null {
  const record = asRecord(key);
  if (!record) return null;
  if (record.type === "Identifier" && !computed && typeof record.name === "string")
    return record.name;
  if (
    record.type === "Literal" &&
    (typeof record.value === "string" || typeof record.value === "number")
  ) {
    return String(record.value);
  }
  return null;
}

function propMatchesSpec(value: JsonValue, spec: PropSpec): boolean {
  switch (spec.type) {
    case "array":
      return Array.isArray(value);
    case "object":
      return isPlainObject(value);
    case "null":
      return value === null;
    default:
      return typeof value === spec.type;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function visitChildren(
  node: { children?: unknown[] },
  visitor: (node: unknown, index: number | null, parent: { children: unknown[] } | null) => void,
): void {
  const stack: Array<{
    node: unknown;
    index: number | null;
    parent: { children: unknown[] } | null;
  }> = [{ node, index: null, parent: null }];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) continue;
    visitor(current.node, current.index, current.parent);
    const children = asRecord(current.node)?.children;
    if (!Array.isArray(children)) continue;
    for (let index = children.length - 1; index >= 0; index--) {
      stack.push({ node: children[index], index, parent: { children } });
    }
  }
}

/** Extracts visible prose text from `node` (clamped to `[from, to]`), skipping frontmatter and comments. */
export function proseText(node: PMNode, from = 0, to = node.content.size): string {
  if (from >= to || node.type.name === "frontmatter" || node.type.name === "comment_block") {
    return "";
  }
  const chunks: string[] = [];
  const collectTextblock = (block: PMNode, start: number, end: number) => {
    let text = "";
    block.nodesBetween(start, end, (child, childPos) => {
      if (child.isText) {
        if (child.marks.some((mark) => mark.type.name === "inline_comment")) return false;
        const sliceFrom = Math.max(0, start - childPos);
        const sliceTo = Math.min(child.nodeSize, end - childPos);
        text += (child.text ?? "").slice(sliceFrom, sliceTo);
      } else if (child.type.name === "hard_break") {
        text += "\n";
      } else if (child.isLeaf) {
        text += child.type.spec.leafText?.(child) ?? "";
      }
      return false;
    });
    if (text) chunks.push(text);
  };

  if (node.isTextblock) {
    collectTextblock(node, from, to);
  } else {
    node.nodesBetween(from, to, (child, pos) => {
      if (child.type.name === "frontmatter" || child.type.name === "comment_block") return false;
      if (!child.isTextblock) return true;
      const blockStart = pos + 1;
      const start = Math.max(0, from - blockStart);
      const end = Math.min(child.content.size, to - blockStart);
      if (start < end) collectTextblock(child, start, end);
      return false;
    });
  }
  return chunks.join("\n");
}
