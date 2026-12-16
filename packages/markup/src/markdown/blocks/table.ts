import type { Node as PMNode } from "prosemirror-model";
import {
  inlineContentToMdast,
  type MdastInline,
  type MdastTable,
  type MdastTableCell,
  parseInlineChildren,
  stringifyBlock,
} from "../../helpers.js";
import { originalSource, type PreparedSource } from "../../prepared-source.js";
import type { BlockCodec, SerializeContext } from "../../types.js";
import { isContainerBlockPrefix, stripIndentedQuotePrefix } from "../container.js";
import { markdownSyntax } from "../syntax.js";
import { parseHtmlTable, serializeHtmlTable } from "./table-html.js";

const GFM_INGRESS_HARD_BREAK = "<br/>";

/**
 * Remark cannot recognize a pipe-table row continued by a Markdown hard break.
 * Fold that ingress-only spelling before parsing; serialization never emits it.
 */
export function normalizeGfmTableHardBreaks(source: string): string {
  return prepareGfmTableHardBreaks(source).value;
}

export function prepareGfmTableHardBreaks(source: string): PreparedSource {
  if (!source.includes("\\\n") && !source.includes("\\\r\n")) return originalSource(source);
  const lines = source.split("\n");
  const lineOffsets: number[] = [];
  let offset = 0;
  for (const line of lines) {
    lineOffsets.push(offset);
    offset += line.length + 1;
  }
  const code = markdownSyntax(source).code;
  const replacements: Replacement[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const lineFrom = lineOffsets[index] ?? source.length;
    const lineTo = lineFrom + line.length;
    if (code.some((region) => region.from <= lineTo && region.to >= lineFrom)) {
      index++;
      continue;
    }

    const header = pipeRowAt(lines, index);
    const delimiter = header ? pipeRowAt(lines, header.end + 1) : null;
    if (!header || !delimiter || !isDelimiterRow(delimiter.value)) {
      index++;
      continue;
    }

    replacements.push(...header.replacements, ...delimiter.replacements);
    index = delimiter.end + 1;
    while (index < lines.length) {
      const row = pipeRowAt(lines, index);
      if (!row || isDelimiterRow(row.value)) break;
      replacements.push(...row.replacements);
      index = row.end + 1;
    }
  }

  if (replacements.length === 0) return originalSource(source);
  return applyReplacements(source, replacements, lineOffsets);
}

interface Replacement {
  fromLine: number;
  fromColumn: number;
  toLine: number;
  toColumn: number;
  value: string;
}

function applyReplacements(
  source: string,
  replacements: readonly Replacement[],
  lineOffsets: readonly number[],
): PreparedSource {
  let cursor = 0;
  let value = "";
  const originalOffsets = [0];
  const appendOriginal = (to: number) => {
    value += source.slice(cursor, to);
    for (; cursor < to; cursor++) originalOffsets.push(cursor + 1);
  };
  for (const replacement of replacements) {
    const from = (lineOffsets[replacement.fromLine] ?? source.length) + replacement.fromColumn;
    const to = (lineOffsets[replacement.toLine] ?? source.length) + replacement.toColumn;
    appendOriginal(from);
    value += replacement.value;
    for (let index = 1; index <= replacement.value.length; index++) {
      originalOffsets.push(index === replacement.value.length ? to : from);
    }
    cursor = to;
  }
  appendOriginal(source.length);
  return { value, originalOffsets };
}

export const tableCodec: BlockCodec<MdastTable> = {
  name: "table",

  serialize(node, ctx) {
    if (!ctx.inHtmlTable) {
      const pipe = trySerializePipeTable(node, ctx);
      if (pipe !== null) return pipe;
    }
    return serializeHtmlTable(node, ctx);
  },

  parse(ast, ctx) {
    if (ast.type !== "table") return parseHtmlTable(ast, ctx);
    if (ast.children.length === 0) return null;

    const align = ast.align ?? [];
    return ctx.schema.node(
      "table",
      null,
      ast.children.map((row, rowIndex) =>
        ctx.schema.node(
          "table_row",
          null,
          row.children.map((cell, colIndex) =>
            ctx.schema.node(
              rowIndex === 0 ? "table_header" : "table_cell",
              { alignment: align[colIndex] ?? null },
              [
                ctx.schema.node(
                  "paragraph",
                  null,
                  parseInlineChildren(hardBreaksFromGfm(cell.children), ctx),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  },
};

function hardBreaksFromGfm(children: MdastTableCell["children"]): MdastTableCell["children"] {
  return replaceHardBreaks(children, (node) => {
    if (node.type === "html" && node.value === GFM_INGRESS_HARD_BREAK) return { type: "break" };
    if (node.type === "mdxJsxTextElement") {
      const jsx = node as {
        name: string | null;
        children: MdastInline[];
        attributes: Array<{ type: string; name?: string; value?: unknown }>;
      };
      if (jsx.name === "br" && jsx.children.length === 0 && jsx.attributes.length === 0) {
        return { type: "break" };
      }
    }
    return node;
  });
}

function replaceHardBreaks(
  children: MdastTableCell["children"],
  replace: (node: MdastInline) => MdastInline,
): MdastTableCell["children"] {
  return children.map((child) => {
    const replaced = replace(child);
    if (!("children" in replaced) || !Array.isArray(replaced.children)) return replaced;
    return {
      ...replaced,
      children: replaceHardBreaks(replaced.children as MdastInline[], replace),
    } as MdastInline;
  });
}

function pipeRowAt(
  lines: readonly string[],
  start: number,
): { value: string; end: number; replacements: Replacement[] } | null {
  const first = lines[start];
  const prefix = first === undefined ? null : tableLinePrefix(lines, start);
  if (first === undefined || prefix === null) return null;

  let value = first;
  let end = start;
  const replacements: Replacement[] = [];
  while (hasOddTrailingBackslash(value)) {
    const continuation = lines[end + 1];
    const continuedPrefix = continuationPrefix(prefix);
    if (continuation === undefined || !continuation.startsWith(continuedPrefix)) return null;
    value = `${value.slice(0, -1)}${GFM_INGRESS_HARD_BREAK}${continuation.slice(continuedPrefix.length)}`;
    replacements.push({
      fromLine: end,
      fromColumn: (lines[end] ?? "").length - 1,
      toLine: end + 1,
      toColumn: continuedPrefix.length,
      value: GFM_INGRESS_HARD_BREAK,
    });
    end++;
  }
  return value.trimEnd().endsWith("|") ? { value, end, replacements } : null;
}

function hasOddTrailingBackslash(value: string): boolean {
  const match = value.match(/\\+$/);
  return match !== null && match[0].length % 2 === 1;
}

function isDelimiterRow(value: string): boolean {
  const cells = value
    .slice(value.indexOf("|"))
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|");
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell.trim()));
}

function continuationPrefix(prefix: string): string {
  return prefix.replace(/(^|> )([-+*] |\d+[.)] )$/, (_match, container: string, marker: string) => {
    return `${container}${" ".repeat(marker.length)}`;
  });
}

function tableLinePrefix(lines: readonly string[], index: number): string | null {
  const line = lines[index];
  if (line === undefined) return null;
  const pipe = line.indexOf("|");
  if (pipe === -1) return null;
  const prefix = line.slice(0, pipe);
  const { remainder } = stripIndentedQuotePrefix(lines, index, prefix);
  return isContainerBlockPrefix(lines, index, remainder) ? prefix : null;
}

type PipeAlign = "left" | "center" | "right" | null;
const PIPE_ALIGNMENTS = new Set<string>(["left", "center", "right"]);

function trySerializePipeTable(table: PMNode, ctx: SerializeContext): string | null {
  const align = pipeTableAlignments(table);
  if (!align) return null;

  const rows: MdastTable["children"] = [];
  for (let rowIndex = 0; rowIndex < table.childCount; rowIndex += 1) {
    const row = table.child(rowIndex);
    const cells: MdastTableCell[] = [];
    for (let colIndex = 0; colIndex < row.childCount; colIndex += 1) {
      const children = inlineContentToMdast(row.child(colIndex).child(0), ctx);
      if (hasUnsafeRawPipeInline(children)) return null;
      cells.push({ type: "tableCell", children });
    }
    rows.push({ type: "tableRow", children: cells });
  }

  return stringifyBlock(ctx, { type: "table", align, children: rows });
}

function pipeTableAlignments(table: PMNode): PipeAlign[] | null {
  if (table.childCount === 0) return null;
  const colCount = table.child(0).childCount;
  if (colCount === 0) return null;

  const alignments: PipeAlign[] = [];
  for (let rowIndex = 0; rowIndex < table.childCount; rowIndex += 1) {
    const row = table.child(rowIndex);
    if (row.childCount !== colCount) return null;
    const expectedType = rowIndex === 0 ? "table_header" : "table_cell";

    for (let colIndex = 0; colIndex < colCount; colIndex += 1) {
      const cell = row.child(colIndex);
      if (cell.type.name !== expectedType) return null;
      if ((cell.attrs.colspan ?? 1) !== 1 || (cell.attrs.rowspan ?? 1) !== 1) return null;
      const rawAlign = cell.attrs.alignment;
      if (rawAlign !== null && rawAlign !== undefined && !PIPE_ALIGNMENTS.has(String(rawAlign))) {
        return null;
      }
      const alignment = (rawAlign ?? null) as PipeAlign;
      if (rowIndex === 0) alignments.push(alignment);
      else if (alignments[colIndex] !== alignment) return null;
      if (!isPipeTableCell(cell)) return null;
    }
  }
  return alignments;
}

function isPipeTableCell(cell: PMNode): boolean {
  if (cell.childCount !== 1) return false;
  const block = cell.child(0);
  if (block.type.name !== "paragraph") return false;
  if (
    block.attrs.level != null ||
    block.attrs.align != null ||
    block.attrs.path != null ||
    block.attrs.marker != null
  ) {
    return false;
  }
  // GFM trims leading and trailing whitespace around pipe cell content.
  if (block.childCount > 0) {
    const first = block.firstChild;
    if (
      first?.isText &&
      /^\s/.test(first.text ?? "") &&
      !first.marks.some((mark) => mark.type.name === "code")
    ) {
      return false;
    }
    const last = block.lastChild;
    if (
      last?.isText &&
      /\s$/.test(last.text ?? "") &&
      !last.marks.some((mark) => mark.type.name === "code")
    ) {
      return false;
    }
  }
  let valid = true;
  block.forEach((child) => {
    if (!valid) return;
    if (child.type.name === "hard_break") {
      valid = false;
      return;
    }
    if (child.isText && /[\r\n]/.test(child.text ?? "")) {
      valid = false;
    }
    // micromark reads `\|` in a cell as an escaped pipe even inside code, so code holding
    // a pipe after an odd run of backslashes cannot be spelled in a pipe cell.
    if (
      child.isText &&
      child.marks.some((mark) => mark.type.name === "code") &&
      /(?<!\\)(?:\\\\)*\\\|/.test(child.text ?? "")
    ) {
      valid = false;
    }
  });
  return valid;
}

function hasUnsafeRawPipeInline(nodes: readonly MdastInline[]): boolean {
  for (const node of nodes) {
    if (node.type === "html" || node.type === "inlineComment") {
      const value = (node as { value?: unknown }).value;
      if (typeof value === "string" && /[|\r\n]/.test(value)) return true;
    }
    if ("children" in node && Array.isArray(node.children)) {
      if (hasUnsafeRawPipeInline(node.children as readonly MdastInline[])) return true;
    }
  }
  return false;
}
