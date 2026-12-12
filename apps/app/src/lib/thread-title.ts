import { msg } from "@lingui/core/macro";
import { markdownParser, markdownPlainText } from "@meridian/markup";

import { i18n } from "./i18n";

const DEFAULT_THREAD_TITLE_MSG = msg`Untitled chat`;

export function defaultThreadTitle(): string {
  return i18n._(DEFAULT_THREAD_TITLE_MSG);
}

export function displayThreadTitle(title: string | null | undefined): string {
  const trimmed = title?.trim();
  return trimmed ? trimmed : defaultThreadTitle();
}

const DERIVED_TITLE_MAX = 40;

const MARKDOWN_LINK = /!?\[([^\]]*)\]\((?:<[^>]*>|[^)\s]*)\)/g;
// A pill reads as its own word: where it meets a letter or digit of a script that spaces its
// words, a space goes between them. CJK, Thai and Korean particles join it directly.
const PILL_EDGE = "\uE000";
const PILL_EDGES = new RegExp(`${PILL_EDGE}+`, "g");
const SPACED_CHAR =
  /(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Hangul}])[\p{L}\p{N}]/u;
const parser = markdownParser().freeze();

export function deriveTitleFromMessage(text: string): string {
  const spaced = text
    .replace(MARKDOWN_LINK, `${PILL_EDGE}$1${PILL_EDGE}`)
    .replace(PILL_EDGES, (edge: string, offset: number, source: string) =>
      SPACED_CHAR.test(source[offset - 1] ?? "") &&
      SPACED_CHAR.test(source[offset + edge.length] ?? "")
        ? " "
        : "",
    );
  // The message is markdown: read it as the writer sees it, without escapes or emphasis markers.
  const normalized = markdownPlainText(parser.parse(spaced)).replace(/\s+/g, " ").trim();
  if (!normalized) return defaultThreadTitle();
  if (normalized.length <= DERIVED_TITLE_MAX) return normalized;

  const slice = normalized.slice(0, DERIVED_TITLE_MAX);
  const lastSpace = slice.lastIndexOf(" ");
  const head = lastSpace > DERIVED_TITLE_MAX * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${head.trimEnd()}…`;
}
