import { wordDiff } from "../diff/tokens.js";
import type { ViewPassage } from "./document-view.js";

export function truncateWords(text: string, maxWords = 8): string {
  const words = [...text.matchAll(/\S+/g)];
  if (words.length <= maxWords) return text;
  const lastWord = words[maxWords - 1];
  const end = (lastWord?.index ?? 0) + (lastWord?.[0].length ?? 0);
  return text.slice(0, end);
}

function critic(was: string, now: string): string {
  const parts = wordDiff(was, now);
  let out = "";
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const next = parts[i + 1];
    if (part.kind === "same") out += escaped(part.text);
    else if (next && next.kind !== "same") {
      const [was, now] = part.kind === "removed" ? [part, next] : [next, part];
      out += `{~~${escaped(was.text)}~>${escaped(now.text)}~~}`;
      i++;
    } else
      out += part.kind === "added" ? `{++${escaped(part.text)}++}` : `{--${escaped(part.text)}--}`;
  }
  return out;
}

const escaped = (text: string) => text.replace(/([+\-~<=])\}/g, "$1\\}").replace(/~>/g, "~\\>");

const WINDOW = 120;
const SLACK = 24;

export function grepExcerpt(
  passage: ViewPassage,
  verbose: boolean,
): { text: string; whole: boolean } {
  return verbose ? { text: passage.excerpt, whole: true } : around(passage);
}

function around({ excerpt, anchor }: ViewPassage): { text: string; whole: boolean } {
  const flat = excerpt.replace(/\s+/gu, " ").trim();
  const flatOffset = (offset: number) =>
    excerpt.slice(0, offset).replace(/\s+/gu, " ").trimStart().length;
  const at = anchor ? Math.min(flatOffset(anchor.start), flat.length) : 0;
  const length = anchor ? Math.max(flatOffset(anchor.end) - at, 0) : 0;
  let start = at - WINDOW > SLACK ? at - WINDOW : 0;
  let end = flat.length - (at + length + WINDOW) > SLACK ? at + length + WINDOW : flat.length;
  if (start > 0) {
    const space = flat.indexOf(" ", start);
    if (space >= 0 && space < at) start = space + 1;
  }
  if (end < flat.length) {
    const space = flat.lastIndexOf(" ", end);
    if (space > at + length) end = space;
  }
  const cutStart = start > 0;
  const cutEnd = end < flat.length;
  return {
    text: `${cutStart ? "…" : ""}${flat.slice(start, end)}${cutEnd ? "…" : ""}`,
    whole: !cutStart && !cutEnd,
  };
}

export function changeBody(
  was: string | undefined,
  now: string | undefined,
  moved: boolean,
): string {
  const body =
    was === undefined
      ? `{++${escaped(now as string)}++}`
      : now === undefined
        ? `{--${escaped(was)}--}`
        : critic(was, now);
  return `${moved ? "{>>moved<<}" : ""}${body}`;
}
