import type { Schema } from "prosemirror-model";
import type { MarkupCodec, PMNode } from "./types.js";

export function codeFileBlock(schema: Schema, filetype: string, text: string): PMNode {
  return schema.nodes.code_block.create(
    { language: filetype },
    text.length > 0 ? schema.text(text) : undefined,
  );
}

export function verbatimCodec(base: MarkupCodec, schema: Schema, filetype: string): MarkupCodec {
  const parse = (content: string) => ({ blocks: [codeFileBlock(schema, filetype, content)] });
  const text = (blocks: readonly PMNode[]) => blocks.map((block) => block.textContent).join("\n");
  return {
    ...base,
    parse,
    parseWithSpans: (content) => ({ ...parse(content), spans: [] }),
    parseWithBlockRanges: (content) => ({
      ...parse(content),
      blockRanges: [{ from: 0, to: content.length }],
    }),
    serialize: (blocks) => text(blocks),
    serializeBlock: (block) => block.textContent,
    serializeBlocks: (blocks) =>
      blocks.map((block) => ({ body: block.textContent, gap: "", open: "" })),
  };
}
