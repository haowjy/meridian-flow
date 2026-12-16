import { isListed } from "@meridian/prosemirror-schema";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { CheckBlock } from "@/core/prose-check";

export type ExtractedBlock = CheckBlock & {
  /** 1-based index among all eligible prose paragraphs in the document. */
  paragraphNumber: number;
  /** 1-based index among all top-level blocks in the document (matches the `read` tool's numbering). */
  blockNumber: number;
  /** Start position of the paragraph node inside the ProseMirror doc. */
  pos: number;
  /** End position (`pos + node.nodeSize`) of the paragraph node inside the doc. */
  endPos: number;
  /**
   * Each UTF-16 code unit of `text` as an offset from the paragraph's content
   * start. Inline atoms (`reference` chips, `hard_break`, images) emit one
   * separator character at `-1`, so decorations never land inside an atom or
   * span a `hard_break`.
   */
  offsets: readonly number[];
};

export type PmRange = { from: number; to: number };

type NodeText = { text: string; offsets: readonly number[] };

// ProseMirror nodes are immutable, so an unchanged paragraph keeps its node
// object across edits and its text (the same string, so callers can compare
// by reference) comes from here instead of a re-walk.
const nodeTexts = new WeakMap<PMNode, NodeText>();

export function isEligibleProseParagraph(node: PMNode): boolean {
  return (
    node.type.name === "paragraph" &&
    node.attrs.level == null &&
    !isListed(node.attrs.path) &&
    typeof node.attrs.id === "string" &&
    node.attrs.id.length > 0
  );
}

function textOf(node: PMNode): NodeText {
  const cached = nodeTexts.get(node);
  if (cached) return cached;
  const parts: string[] = [];
  const offsets: number[] = [];
  node.forEach((child, childOffset) => {
    if (child.isText && child.text) {
      parts.push(child.text);
      for (let i = 0; i < child.text.length; i += 1) offsets.push(childOffset + i);
      return;
    }
    parts.push(child.type.name === "hard_break" ? "\n" : " ");
    offsets.push(-1);
  });
  const extracted = { text: parts.join(""), offsets };
  nodeTexts.set(node, extracted);
  return extracted;
}

/** Eligible body paragraphs among the doc's direct children; only changed paragraphs are re-read. */
export function extractEligibleBlocks(doc: PMNode): ExtractedBlock[] {
  const blocks: ExtractedBlock[] = [];
  doc.forEach((node, offset, index) => {
    if (!isEligibleProseParagraph(node)) return;
    const { text, offsets } = textOf(node);
    blocks.push({
      blockId: node.attrs.id as string,
      paragraphNumber: blocks.length + 1,
      blockNumber: index + 1,
      pos: offset,
      endPos: offset + node.nodeSize,
      text,
      offsets,
    });
  });
  return blocks;
}

/** Top-level blocks whose content `tr` changed, with their range in `tr.doc`; visits only the changed ranges. */
export function touchedBlocks(tr: Transaction): Map<string, PmRange> {
  const touched = new Map<string, PmRange>();
  if (!tr.docChanged) return touched;
  const size = tr.doc.content.size;
  for (let i = 0; i < tr.mapping.maps.length; i += 1) {
    const tail = tr.mapping.slice(i + 1);
    tr.mapping.maps[i]!.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      // One position of slack each side, so a change at a block boundary touches both blocks.
      const from = Math.max(0, Math.min(size, tail.map(newStart, -1) - 1));
      const to = Math.max(from, Math.min(size, tail.map(newEnd, 1) + 1));
      tr.doc.nodesBetween(from, to, (node, pos) => {
        const id = node.attrs.id;
        if (typeof id === "string" && id.length > 0) {
          touched.set(id, { from: pos, to: pos + node.nodeSize });
        }
        return false;
      });
    });
  }
  return touched;
}

/**
 * Maps a UTF-16 `[start, end)` span in `block.text` into one or more contiguous
 * ProseMirror text ranges, splitting around any inline atom so decorations
 * never touch a `reference` chip or span a `hard_break`.
 */
export function mapRawSpanToPmRanges(block: ExtractedBlock, start: number, end: number): PmRange[] {
  const contentStart = block.pos + 1;
  const clampedStart = Math.max(0, Math.min(start, block.offsets.length));
  const clampedEnd = Math.max(clampedStart, Math.min(end, block.offsets.length));
  const ranges: PmRange[] = [];
  let runStart = -1;
  let runEnd = -1;
  const flush = () => {
    if (runStart >= 0 && runEnd > runStart) ranges.push({ from: runStart, to: runEnd });
    runStart = -1;
    runEnd = -1;
  };
  for (let i = clampedStart; i < clampedEnd; i += 1) {
    const offset = block.offsets[i]!;
    if (offset < 0) {
      flush();
      continue;
    }
    const pmPos = contentStart + offset;
    if (runStart >= 0 && pmPos === runEnd) {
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
