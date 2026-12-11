import type { RoomDocs } from "@meridian/document-model";
import { cursorAt, type DocCursor, resolveCursor } from "@meridian/loro-prosemirror";
import type { PMNode } from "@meridian/markup";
import type { TextEnd } from "../model/types.js";

export interface CaretPlanInput {
  docs: RoomDocs;
  blocks: readonly PMNode[];
  kind: "remove" | "find" | "blocks";
  resolved?: { block: number; offset: number };
  textEnds: readonly TextEnd[];
  touched: ReadonlySet<string>;
}

export function planCaret(input: CaretPlanInput): DocCursor | null {
  const { docs, blocks, kind, resolved, textEnds, touched } = input;
  if (kind === "remove" || blocks.length === 0) return null;
  const doc = documentOf(blocks);
  if (kind === "find") {
    return (
      (resolved ? resolvedCaret(docs, resolved, textEnds, blocks, doc) : null) ??
      textEndCaret(docs, textEnds, doc)
    );
  }
  return blockEndCaret(docs, touched, doc);
}

export function settleCaret(
  docs: RoomDocs,
  planned: DocCursor | null,
  before: readonly PMNode[],
  after: readonly PMNode[],
): DocCursor | null {
  if (after.length === 0) return null;
  const afterDoc = documentOf(after);
  if (planned) {
    const position = resolveCursor(docs, afterDoc, planned);
    if (position !== null) return cursorAt(docs, afterDoc.resolve(position));
  }
  return besideStructure(docs, before, afterDoc);
}

type LocatedTextblock = { id: string; node: PMNode; start: number };

function locatedIn(root: PMNode, rootPos: number): LocatedTextblock[] {
  if (root.isTextblock) {
    return typeof root.attrs.id === "string"
      ? [{ id: root.attrs.id, node: root, start: rootPos + 1 }]
      : [];
  }
  const out: LocatedTextblock[] = [];
  root.descendants((node, pos) => {
    if (node.isTextblock) {
      if (typeof node.attrs.id === "string")
        out.push({ id: node.attrs.id, node, start: rootPos + pos + 2 });
      return false;
    }
    return true;
  });
  return out;
}

function locatedTextblocks(doc: PMNode): LocatedTextblock[] {
  const out: LocatedTextblock[] = [];
  doc.forEach((top, offset) => {
    out.push(...locatedIn(top, offset));
  });
  return out;
}

function textEndCaret(docs: RoomDocs, ends: readonly TextEnd[], doc: PMNode): DocCursor | null {
  if (ends.length === 0) return null;
  const offsets = new Map<string, number>();
  for (const { block, offset } of ends)
    offsets.set(block, Math.max(offsets.get(block) ?? 0, offset));
  let target: { start: number; offset: number } | undefined;
  for (const block of locatedTextblocks(doc)) {
    const offset = offsets.get(block.id);
    if (offset !== undefined)
      target = { start: block.start, offset: Math.min(offset, block.node.content.size) };
  }
  return target ? cursorAt(docs, doc.resolve(target.start + target.offset)) : null;
}

function blockEndCaret(
  docs: RoomDocs,
  written: ReadonlySet<string>,
  doc: PMNode,
): DocCursor | null {
  if (written.size === 0) return null;
  let target: number | undefined;
  doc.forEach((top, topOffset) => {
    if (!written.has(top.attrs.id as string)) return;
    const last = locatedIn(top, topOffset).at(-1);
    if (last) target = last.start + last.node.content.size;
  });
  return target === undefined ? null : cursorAt(docs, doc.resolve(target));
}

function resolvedCaret(
  docs: RoomDocs,
  caret: { block: number; offset: number },
  ends: readonly TextEnd[],
  blocks: readonly PMNode[],
  doc: PMNode,
): DocCursor | null {
  const top = blocks[caret.block];
  if (!top) return null;
  let topOffset = 0;
  for (let index = 0; index < caret.block; index++) topOffset += blocks[index].nodeSize;
  let consumed = 0;
  const starts = locatedIn(top, topOffset).map((block) => {
    const entry = { ...block, consumed };
    consumed += block.node.textContent.length;
    return entry;
  });
  const candidates = starts
    .map((target) => ({ target, local: caret.offset - target.consumed }))
    .filter(({ target, local }) => local >= 0 && local <= target.node.textContent.length);
  const applied = ends
    .toReversed()
    .find((end) => candidates.some(({ target }) => target.id === end.block));
  const chosen =
    candidates.length === 1
      ? candidates[0]
      : candidates.find(({ target }) => target.id === applied?.block);
  if (!chosen) return null;
  const pmOffset = textOffset(chosen.target.node, chosen.local);
  if (pmOffset !== null) return cursorAt(docs, doc.resolve(chosen.target.start + pmOffset));
  if (!applied || chosen.target.id !== applied.block) return null;
  return cursorAt(
    docs,
    doc.resolve(chosen.target.start + Math.min(applied.offset, chosen.target.node.content.size)),
  );
}

function textOffset(block: PMNode, wanted: number): number | null {
  let text = 0;
  let pm = 0;
  const candidates = new Set<number>();
  for (let index = 0; index < block.childCount; index++) {
    const child = block.child(index);
    if (child.isText) {
      const size = child.text?.length ?? 0;
      if (wanted >= text && wanted <= text + size) candidates.add(pm + wanted - text);
      text += size;
    } else {
      const size = child.textContent.length;
      if (size === 0) {
        if (wanted === text) {
          candidates.add(pm);
          candidates.add(pm + child.nodeSize);
        }
      } else {
        if (wanted === text) candidates.add(pm);
        else if (wanted > text && wanted <= text + size) candidates.add(pm + child.nodeSize);
      }
      text += size;
    }
    pm += child.nodeSize;
  }
  if (wanted === text) candidates.add(pm);
  return candidates.size === 1 ? [...candidates][0] : null;
}

function documentOf(blocks: readonly PMNode[]): PMNode {
  const schema = blocks[0]?.type.schema;
  if (!schema) throw new Error("Cannot make a caret in an empty document");
  return schema.topNodeType.create(null, [...blocks]);
}

function besideStructure(
  docs: RoomDocs,
  before: readonly PMNode[],
  afterDoc: PMNode,
): DocCursor | null {
  const beforeBlocks = before.length === 0 ? [] : locatedTextblocks(documentOf(before));
  const afterBlocks = locatedTextblocks(afterDoc);
  const same = (a: LocatedTextblock, b: LocatedTextblock) => a.id === b.id && a.node.eq(b.node);
  let head = 0;
  while (
    head < beforeBlocks.length &&
    head < afterBlocks.length &&
    same(beforeBlocks[head], afterBlocks[head])
  )
    head++;
  let tail = 0;
  while (
    tail < beforeBlocks.length - head &&
    tail < afterBlocks.length - head &&
    same(beforeBlocks[beforeBlocks.length - 1 - tail], afterBlocks[afterBlocks.length - 1 - tail])
  )
    tail++;
  if (head + tail === beforeBlocks.length && head + tail === afterBlocks.length) return null;
  const last = afterBlocks.length - tail - 1;
  const target =
    last >= 0
      ? { block: afterBlocks[last], offset: afterBlocks[last].node.content.size }
      : afterBlocks[0] && { block: afterBlocks[0], offset: 0 };
  if (!target) return null;
  return cursorAt(docs, afterDoc.resolve(target.block.start + target.offset));
}
