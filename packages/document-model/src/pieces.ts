import { Groups } from "./groups.js";
import { type BlockId, pieceEnds } from "./shape.js";
import type { StructureView } from "./structure.js";

export function linkedPieces(keys: Iterable<string>): Groups {
  const linked = new Groups([]);
  for (const key of keys) {
    const [a, b] = pieceEnds(key);
    linked.add(a);
    linked.add(b);
    linked.join(a, b);
  }
  return linked;
}

export function piecesOf(view: StructureView, blocks: Iterable<BlockId>): Map<string, BlockId> {
  const out = new Map<string, BlockId>();
  const keys = view.overrideKeys("pieces");
  if (keys.length === 0) return out;
  const linked = linkedPieces(keys);
  const owner = new Map<BlockId, BlockId>();
  for (const id of blocks)
    if (linked.has(id) && !owner.has(linked.find(id))) owner.set(linked.find(id), id);
  for (const key of keys) {
    const by = owner.get(linked.find(pieceEnds(key)[0]));
    if (by !== undefined) out.set(key, by);
  }
  return out;
}
