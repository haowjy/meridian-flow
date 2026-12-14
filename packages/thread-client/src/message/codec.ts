import { type MarkupCodec, markdownCodec } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import type { MessageDoc } from "./types";

type DocumentSchema = ReturnType<typeof buildDocumentSchema>;

let cachedSchema: DocumentSchema | null = null;
let cachedCodec: MarkupCodec | null = null;

export const COMPOSER_MARKS: ReadonlySet<string> = new Set([
  "strong",
  "em",
  "code",
  "strike",
  "link",
]);

export function isPlainParagraph(node: MessageDoc | undefined): boolean {
  if (node?.type !== "paragraph") return false;
  if (node.attrs?.level != null) return false;
  return typeof node.attrs?.path !== "string" || node.attrs.path.length === 0;
}

export function messageDocumentSchema(): DocumentSchema {
  if (!cachedSchema) cachedSchema = buildDocumentSchema();
  return cachedSchema;
}

export function messageMarkdownCodec(): MarkupCodec {
  if (!cachedCodec) cachedCodec = markdownCodec({ schema: messageDocumentSchema() });
  return cachedCodec;
}

export type Sentinel = {
  format(id: number): string;
  formatSkill(id: number): string;
  formatCodePill(id: number, backtickRun: number): string;
  re: RegExp;
  occurrenceRe: RegExp;
};

export function createSentinel(rawText: string): Sentinel {
  let tag = "M";
  while (rawText.includes(`\uE000${tag}`)) tag += "M";
  const format = (id: number) => `\uE000${tag}:${id}\uE001`;
  return {
    format,
    // Leading `/` lets the codec escape a preceding `\` as `\\`, matching `/slug` on the wire.
    formatSkill: (id: number) => `/${format(id)}`,
    // Appends the pill's longest backtick run so the codec picks a wider inline-code fence.
    formatCodePill: (id: number, backtickRun: number) =>
      `\uE000${tag}:${id}${"`".repeat(backtickRun)}\uE001`,
    re: new RegExp(`\uE000${tag}:(\\d+)\uE001`, "g"),
    occurrenceRe: new RegExp(
      `\\[\uE000${tag}:(\\d+)\uE001\\]\\(\uE000${tag}:\\1\uE001\\)|\\/\uE000${tag}:(\\d+)\uE001|\uE000${tag}:(\\d+)\`*\uE001`,
      "g",
    ),
  };
}
