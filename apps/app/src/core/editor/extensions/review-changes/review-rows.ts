import { type WordPart, wordDiff } from "@meridian/agent-edit/diff";
import {
  type BlockId,
  COMMENT_STYLE_PREFIX,
  type InlineItem,
  indexChanges,
  type RoomDocs,
  type ShapeBlock,
  sameValue,
} from "@meridian/document-model";

export type ReviewParagraph = {
  id: BlockId;
  kind: "edited" | "added" | "removed" | "moved" | "restyled" | "commented";
  reference: ShapeBlock | null;
  words: readonly WordPart[];
  before: BlockId | null;
};

export type ReviewRow = {
  id: string;
  members?: readonly string[];
  paragraphs: readonly ReviewParagraph[];
  anchor: BlockId | null;
  removed: boolean;
};

export type TextBlock = Extract<ShapeBlock, { kind: "text" }>;

export function blockText(block: TextBlock): string {
  let text = "";
  for (const item of block.inline) {
    if (item.kind === "text") text += item.text;
    else if (item.node === "reference") text += String(item.attrs.label ?? "");
  }
  return text;
}

function readingOrder(
  reference: ReadonlyMap<BlockId, unknown>,
  fork: ReadonlyMap<BlockId, unknown>,
) {
  const merged: BlockId[] = [];
  const referenceIds = [...reference.keys()];
  const referenceIndex = new Map(referenceIds.map((id, index) => [id, index]));
  let cursor = 0;
  const takeUpTo = (end: number) => {
    for (; cursor < end; cursor++)
      if (!fork.has(referenceIds[cursor])) merged.push(referenceIds[cursor]);
  };
  for (const id of fork.keys()) {
    const index = referenceIndex.get(id);
    if (index !== undefined && index >= cursor) {
      takeUpTo(index);
      cursor = index + 1;
    }
    merged.push(id);
  }
  takeUpTo(referenceIds.length);
  const order = new Map(merged.map((id, index) => [id, index]));
  const anchorFrom = (index: number): BlockId | null => {
    for (let at = index; at < merged.length; at++) if (fork.has(merged[at])) return merged[at];
    return null;
  };
  return { merged, order, anchorFrom };
}

export function allBlocks(blocks: readonly ShapeBlock[], into = new Map<BlockId, ShapeBlock>()) {
  for (const block of blocks) {
    into.set(block.id, block);
    if (block.kind === "container") allBlocks(block.children, into);
  }
  return into;
}

function withoutCommentMarks(inline: readonly InlineItem[]): InlineItem[] {
  const result: InlineItem[] = [];
  for (const item of inline) {
    const marks: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(item.marks)) {
      if (!key.startsWith(COMMENT_STYLE_PREFIX)) marks[key] = value;
    }
    const prev = result.at(-1);
    if (item.kind === "text" && prev?.kind === "text" && sameValue(prev.marks, marks)) {
      result[result.length - 1] = { ...prev, text: prev.text + item.text };
    } else {
      result.push({ ...item, marks });
    }
  }
  return result;
}

const sameStyle = (a: ShapeBlock, b: ShapeBlock) =>
  a.node === b.node &&
  sameValue(a.attrs, b.attrs) &&
  (a.kind !== "text" || b.kind !== "text" || sameValue(a.inline, b.inline));

const sameStyleWithoutComments = (a: ShapeBlock, b: ShapeBlock) =>
  a.node === b.node &&
  sameValue(a.attrs, b.attrs) &&
  a.kind === "text" &&
  b.kind === "text" &&
  sameValue(withoutCommentMarks(a.inline), withoutCommentMarks(b.inline));

function changedBlock(
  id: BlockId,
  reference: ShapeBlock | undefined,
  draft: ShapeBlock | undefined,
  before: BlockId | null,
  structural: boolean,
): ReviewParagraph | null {
  if (reference && draft) {
    if (reference.kind === "text" && draft.kind === "text") {
      const words = wordDiff(blockText(reference), blockText(draft));
      if (words.some((part) => part.kind !== "same"))
        return { id, kind: "edited", reference, words, before: id };
    }
    if (!sameStyle(reference, draft)) {
      return {
        id,
        kind: sameStyleWithoutComments(reference, draft) ? "commented" : "restyled",
        reference,
        words: [],
        before: id,
      };
    }
    return structural ? { id, kind: "moved", reference, words: [], before: id } : null;
  }
  if (draft) return { id, kind: "added", reference: null, words: [], before: id };
  if (reference) return { id, kind: "removed", reference, words: [], before };
  return null;
}

function descendants(block: ShapeBlock, into: BlockId[] = []): BlockId[] {
  if (block.kind === "container")
    for (const child of block.children) {
      into.push(child.id);
      descendants(child, into);
    }
  return into;
}

export function textHash(text: string): number {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

export function reviewRows(
  draft: RoomDocs,
  liveBlocks: ReadonlyMap<BlockId, ShapeBlock>,
  fork: readonly ShapeBlock[],
) {
  const { changes, structural, linked } = indexChanges(draft);
  return rowsOf(changes, structural, linked, liveBlocks, fork);
}

/** Rows against a base that shares no history with the document: its blocks carry the IDs of the
 * document blocks they were matched to, so nothing records splits, joins or moves. */
export function textReviewRows(base: readonly ShapeBlock[], fork: readonly ShapeBlock[]) {
  const sides = {
    base: { blocks: allBlocks(base), parents: parentsOf(base) },
    fork: { blocks: allBlocks(fork), parents: parentsOf(fork) },
  };
  const groups = new Map<BlockId, BlockId[]>();
  for (const id of new Set([...sides.base.blocks.keys(), ...sides.fork.blocks.keys()])) {
    const before = sides.base.blocks.get(id);
    const after = sides.fork.blocks.get(id);
    if (!changedBlock(id, before, after, null, false)) continue;
    // An added or removed block joins the row of the added or removed block that holds it.
    const [own, other] =
      before && after ? [null, null] : after ? [sides.fork, sides.base] : [sides.base, sides.fork];
    let root = id;
    for (let parent = own?.parents.get(root); parent && !other?.blocks.has(parent); ) {
      root = parent;
      parent = own?.parents.get(root);
    }
    const group = groups.get(root);
    if (group) group.push(id);
    else groups.set(root, [id]);
  }
  const changes = [...groups.values()].map((blocks) => ({ blocks }));
  return rowsOf(changes, new Set(), new Set(), sides.base.blocks, fork);
}

function parentsOf(blocks: readonly ShapeBlock[], into = new Map<BlockId, BlockId>()) {
  for (const block of blocks)
    if (block.kind === "container") {
      for (const child of block.children) into.set(child.id, block.id);
      parentsOf(block.children, into);
    }
  return into;
}

function rowsOf(
  changes: readonly { blocks: readonly BlockId[] }[],
  structural: ReadonlySet<BlockId>,
  linked: ReadonlySet<BlockId>,
  liveBlocks: ReadonlyMap<BlockId, ShapeBlock>,
  fork: readonly ShapeBlock[],
) {
  const forkBlocks = allBlocks(fork);
  const { order, anchorFrom } = readingOrder(liveBlocks, forkBlocks);

  const rows: (ReviewRow & { at: number })[] = [];
  for (const change of changes) {
    const shown = new Map<BlockId, ReviewParagraph>();
    for (const id of change.blocks) {
      const block = changedBlock(
        id,
        liveBlocks.get(id),
        forkBlocks.get(id),
        anchorFrom(order.get(id) ?? 0),
        structural.has(id),
      );
      if (block) shown.set(id, block);
    }
    for (const [id, block] of shown) {
      const own = forkBlocks.get(id) ?? liveBlocks.get(id);
      if (block.kind !== "edited" && own && descendants(own).some((inner) => shown.has(inner)))
        shown.delete(id);
    }
    const sorted = [...shown.values()].sort(
      (a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity),
    );
    const first = sorted[0];
    if (!first) continue;
    const at = order.get(first.id) ?? Infinity;
    rows.push({
      id: first.id,
      members: change.blocks,
      paragraphs: sorted,
      anchor: anchorFrom(at),
      removed: sorted.every((block) => block.kind === "removed"),
      at,
    });
  }
  rows.sort((a, b) => a.at - b.at);
  return {
    rows: rows.map(({ at: _at, ...row }) => row),
    index: { order, structural, linked, topLevel: new Set(fork.map((block) => block.id)) },
  };
}

export function updateReviewRows(
  previous: readonly ReviewRow[],
  index: ReturnType<typeof reviewRows>["index"],
  live: ReadonlyMap<BlockId, ShapeBlock>,
  touched: readonly ShapeBlock[],
): ReviewRow[] | null {
  const rows = previous.slice();
  for (const block of touched) {
    const { id } = block;
    const at = rows.findIndex((row) => row.members?.includes(id));
    const row = rows[at];
    const paragraph = changedBlock(id, live.get(id), block, id, index.structural.has(id));
    const changed = paragraph !== null;
    // A piece link or an inserted/removed ancestor can regroup other rows too.
    if (changed !== !!row && (index.linked.has(id) || !index.topLevel.has(id))) return null;
    if (!paragraph) {
      if (row) rows.splice(at, 1);
      continue;
    }
    if (row) {
      rows[at] = { ...row, paragraphs: row.paragraphs.map((p) => (p.id === id ? paragraph : p)) };
    } else {
      const order = index.order.get(id) ?? Infinity;
      const before = rows.findIndex((r) => (index.order.get(r.id) ?? Infinity) > order);
      rows.splice(before < 0 ? rows.length : before, 0, {
        id,
        members: [id],
        paragraphs: [paragraph],
        anchor: id,
        removed: false,
      });
    }
  }
  return rows;
}

export function sameRowList(a: readonly ReviewRow[], b: readonly ReviewRow[]) {
  return (
    a.length === b.length &&
    a.every((row, i) => {
      const other = b[i];
      return (
        row === other ||
        (row.id === other.id &&
          sameValue(row.members, other.members) &&
          row.paragraphs.length === other.paragraphs.length &&
          row.paragraphs.every(
            (p, j) => p.id === other.paragraphs[j].id && p.kind === other.paragraphs[j].kind,
          ))
      );
    })
  );
}
