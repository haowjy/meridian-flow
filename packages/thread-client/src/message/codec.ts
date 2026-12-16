import { type MarkupCodec, markdownCodec } from "@meridian/markup";
import { buildComposerSchema } from "@meridian/prosemirror-schema";

type MessageSchema = ReturnType<typeof buildComposerSchema>;

let cachedSchema: MessageSchema | null = null;
let cachedCodec: MarkupCodec | null = null;

export const COMPOSER_MARKS: ReadonlySet<string> = new Set([
  "strong",
  "em",
  "code",
  "strike",
  "link",
]);

export function messageDocumentSchema(): MessageSchema {
  if (!cachedSchema) cachedSchema = buildComposerSchema();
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
      `\\[\uE000${tag}:(\\d+)\uE001\\]\\(\uE000${tag}:\\1\uE001\\)|\\[\`\uE000${tag}:(\\d+)\uE001\`\\]\\(\uE000${tag}:\\2\uE001\\)|\\/\uE000${tag}:(\\d+)\uE001|\uE000${tag}:(\\d+)\`*\uE001|<a href="\uE000${tag}:(\\d+)\uE001">(?:(<code>)\uE000${tag}:\\5\uE001<\\/code>|\uE000${tag}:\\5\uE001)<\\/a>`,
      "g",
    ),
  };
}
