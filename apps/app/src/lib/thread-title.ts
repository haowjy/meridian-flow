import { msg } from "@lingui/core/macro";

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
// A pill reads as its own word, so a Latin letter or digit touching it gets a space;
// CJK text and punctuation join it directly.
const WORD_CHAR = /[\p{Script=Latin}\d]/u;

export function deriveTitleFromMessage(text: string): string {
  const normalized = text
    .replace(MARKDOWN_LINK, (link: string, label: string, offset: number, source: string) => {
      const before = WORD_CHAR.test(source[offset - 1] ?? "") ? " " : "";
      const after = WORD_CHAR.test(source[offset + link.length] ?? "") ? " " : "";
      return `${before}${label}${after}`;
    })
    .replace(/\s+/g, " ")
    .trim();
  if (!normalized) return defaultThreadTitle();
  if (normalized.length <= DERIVED_TITLE_MAX) return normalized;

  const slice = normalized.slice(0, DERIVED_TITLE_MAX);
  const lastSpace = slice.lastIndexOf(" ");
  const head = lastSpace > DERIVED_TITLE_MAX * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${head.trimEnd()}…`;
}
