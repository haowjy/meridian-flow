import { DIFF_DELETE, DIFF_EQUAL, DIFF_INSERT, diffKeys } from "@meridian/agent-edit/diff";

export type TextSplice = { from: number; to: number; insert: string };

function splitsPair(text: string, at: number): boolean {
  const left = text.charCodeAt(at - 1);
  const right = text.charCodeAt(at);
  return left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff;
}

export function textSplice(before: string, after: string): TextSplice {
  let from = 0;
  let to = before.length;
  let end = after.length;
  while (from < to && from < end && before[from] === after[from]) from++;
  if (splitsPair(before, from) || splitsPair(after, from)) from--;
  while (from < to && from < end && before[to - 1] === after[end - 1]) {
    to--;
    end--;
  }
  if (splitsPair(before, to) || splitsPair(after, end)) {
    to++;
    end++;
  }
  return { from, to, insert: after.slice(from, end) };
}

export function applyTextSplice(
  lastShown: string,
  currentInputValue: string,
  currentReadingValue: string,
): string {
  if (lastShown === currentInputValue) return currentReadingValue;
  if (lastShown === currentReadingValue) return currentInputValue;
  const { from, to, insert } = textSplice(lastShown, currentInputValue);
  const start = Array.from(lastShown.slice(0, from)).length;
  const end = start + Array.from(lastShown.slice(from, to)).length;
  const current = Array.from(currentReadingValue);
  const result: string[] = [];
  let oldAt = 0;
  let newAt = 0;
  let added = false;
  // Delete only characters that still come from the text the input showed, not remote insertions.
  for (const [op, count] of diffKeys(Array.from(lastShown), current)) {
    if (op === DIFF_INSERT) {
      result.push(current.slice(newAt, newAt + count).join(""));
      newAt += count;
      continue;
    }
    const next = oldAt + count;
    if (op === DIFF_EQUAL) {
      const keep = Math.min(count, Math.max(0, start - oldAt));
      result.push(current.slice(newAt, newAt + keep).join(""));
      if (!added && start < next) {
        result.push(insert);
        added = true;
      }
      const tail = Math.min(count, Math.max(0, end - oldAt));
      result.push(current.slice(newAt + tail, newAt + count).join(""));
    } else if (op === DIFF_DELETE && !added && start < next) {
      result.push(insert);
      added = true;
    }
    if (op === DIFF_EQUAL) newAt += count;
    oldAt = next;
  }
  if (!added) result.push(insert);
  return result.join("");
}
