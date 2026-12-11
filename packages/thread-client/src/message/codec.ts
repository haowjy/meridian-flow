import { type MarkupCodec, markdownCodec } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";

type DocumentSchema = ReturnType<typeof buildDocumentSchema>;

let cachedSchema: DocumentSchema | null = null;
let cachedCodec: MarkupCodec | null = null;

export function messageDocumentSchema(): DocumentSchema {
  if (!cachedSchema) cachedSchema = buildDocumentSchema();
  return cachedSchema;
}

export function messageMarkdownCodec(): MarkupCodec {
  if (!cachedCodec) cachedCodec = markdownCodec({ schema: messageDocumentSchema() });
  return cachedCodec;
}

export type Sentinel = {
  tag: string;
  format(id: number): string;
  re: RegExp;
};

export function createSentinel(rawText: string): Sentinel {
  let tag = "M";
  while (rawText.includes(`\uE000${tag}`)) tag += "M";
  return {
    tag,
    format: (id: number) => `\uE000${tag}:${id}\uE001`,
    re: new RegExp(`\uE000${tag}:(\\d+)\uE001`, "g"),
  };
}
