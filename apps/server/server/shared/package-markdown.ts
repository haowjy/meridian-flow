import { mdxCodec, type PMNode } from "@meridian/markup";
import { buildDocumentSchema, isEmptyDocument } from "@meridian/prosemirror-schema";

// Package comparison sees the writer's file-relative destinations, not Flow addresses.
export const packageMarkdownCodec = mdxCodec({ schema: buildDocumentSchema() });

export function serializePackageMarkdown(blocks: readonly PMNode[]): string {
  return isEmptyDocument(blocks)
    ? ""
    : packageMarkdownCodec.serialize([...blocks], {
        spellLink: ({ href }) => ({ href, address: null }),
        spellSource: ({ src }) => ({ href: src, address: null }),
      });
}
