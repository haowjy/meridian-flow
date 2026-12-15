import { isListed } from "@meridian/prosemirror-schema";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { CheckBlock } from "@/core/prose-check";

export type ExtractedBlock = CheckBlock & {
  /** 1-based index among all eligible prose paragraphs in the document. */
  paragraphNumber: number;
  /** Start position of the paragraph node inside the ProseMirror doc. */
  pos: number;
  /** End position (`pos + node.nodeSize`) of the paragraph node inside the doc. */
  endPos: number;
  /**
   * Maps each UTF-16 code unit in `text` to its ProseMirror document position.
   * Inline atoms (`reference` chips, `hard_break`, `image`, etc.) emit a single
   * separator character with `-1` here so decorations never land inside an atom
   * or span across a `hard_break`.
   */
  rawToPm: readonly number[];
};

export type PmRange = { from: number; to: number };

export function isEligibleProseParagraph(node: PMNode): boolean {
  return (
    node.type.name === "paragraph" &&
    node.attrs.level == null &&
    !isListed(node.attrs.path) &&
    typeof node.attrs.id === "string" &&
    node.attrs.id.length > 0
  );
}

/**
 * Walks direct children of `doc` and extracts eligible body paragraphs and
 * prose blockquotes with a UTF-16 `rawToPm` position table.
 */
export function extractEligibleBlocks(doc: PMNode): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  let paragraphNumber = 0;

  doc.forEach((node, offset) => {
    if (!isEligibleProseParagraph(node)) return;
    paragraphNumber += 1;
    const blockId = node.attrs.id as string;
    const contentStart = offset + 1;
    const parts: string[] = [];
    const rawToPm: number[] = [];

    node.forEach((child, childOffset) => {
      if (child.isText && child.text) {
        parts.push(child.text);
        const base = contentStart + childOffset;
        for (let i = 0; i < child.text.length; i += 1) {
          rawToPm.push(base + i);
        }
        return;
      }

      // Inline atoms (reference chips, hard_break, inline images) emit a single
      // boundary character mapped to -1 so decorations never split inside an atom
      // or cross a hard_break.
      parts.push(child.type.name === "hard_break" ? "\n" : " ");
      rawToPm.push(-1);
    });

    blocks.push({
      blockId,
      paragraphNumber,
      pos: offset,
      endPos: offset + node.nodeSize,
      text: parts.join(""),
      rawToPm,
    });
  });

  return blocks;
}

/**
 * Maps a UTF-16 `[start, end)` span in `block.text` into one or more contiguous
 * ProseMirror text ranges, splitting around any inline atom (`rawToPm[i] < 0`)
 * so decorations never touch a `reference` chip or span a `hard_break`.
 */
export function mapRawSpanToPmRanges(block: ExtractedBlock, start: number, end: number): PmRange[] {
  const clampedStart = Math.max(0, Math.min(start, block.rawToPm.length));
  const clampedEnd = Math.max(clampedStart, Math.min(end, block.rawToPm.length));
  if (clampedStart >= clampedEnd) return [];

  const ranges: PmRange[] = [];
  let runStart = -1;
  let runEnd = -1;

  const flush = () => {
    if (runStart >= 0 && runEnd > runStart) {
      ranges.push({ from: runStart, to: runEnd });
    }
    runStart = -1;
    runEnd = -1;
  };

  for (let i = clampedStart; i < clampedEnd; i += 1) {
    const pmPos = block.rawToPm[i];
    if (pmPos < 0) {
      flush();
      continue;
    }
    if (runStart < 0) {
      runStart = pmPos;
      runEnd = pmPos + 1;
    } else if (pmPos === runEnd) {
      runEnd = pmPos + 1;
    } else {
      flush();
      runStart = pmPos;
      runEnd = pmPos + 1;
    }
  }
  flush();

  return ranges;
}
