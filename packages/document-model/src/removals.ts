import type { Frontiers } from "loro-crdt";
import { inMap, scoped } from "./handles.js";
import { structureValues } from "./read.js";
import type { RoomDocs } from "./room-docs.js";
import { type BlockId, blockOfText, DISCARDED_MAP, overrideMap, type TextDocKey } from "./shape.js";
import {
  discardedChangeOf,
  discardedOverrideOf,
  isOrderKey,
  type Removal,
  removalOf,
  StructureView,
} from "./structure.js";
import { docCovers, docVersion } from "./version.js";
import { commitStructure, type DocChange, StructureWriter } from "./write.js";

/**
 * The commit origin of a local write no Ctrl+Z takes back: a restore, a removal written again, a
 * transaction marked `addToHistory: false`, or a write made outside the editor. The editor's Undo
 * history skips every commit under it.
 */
export const UNTRACKED_ORIGIN = "untracked";

/**
 * Bring removed blocks back (design §1, "Removed blocks"): `order[id]` set to the key its record
 * holds, last-writer-wins like any structure value, in a commit no Undo history records. A block
 * that is not removed, or was removed without a record (a malformed value a peer wrote), is left alone.
 * Returns the changes to publish.
 */
export function restore(docs: RoomDocs, ids: Iterable<BlockId>): DocChange[] {
  const view = new StructureView(docs);
  const before = docs.structure.frontiers();
  const writer = new StructureWriter(docs, view);
  for (const id of ids) {
    const removal = view.removal(id);
    if (removal) writer.set("order", id, removal.at);
  }
  const change = commitStructure(docs, before, { origin: UNTRACKED_ORIGIN });
  return change ? [change] : [];
}

export function answerRemovals(
  docs: RoomDocs,
  before: Frontiers,
  {
    typed = [],
    moved = [],
    forkOnly = false,
  }: {
    typed?: Iterable<TextDocKey>;
    moved?: Iterable<BlockId>;
    forkOnly?: boolean;
  } = {},
): DocChange[] {
  const ids = new Set<BlockId>();
  const under = keysUnder(docs);
  const unread = (removal: Removal | null, keys: readonly BlockId[]) =>
    keys.some((key) => {
      const shown = docs.shownTextKey(key);
      const seen = removal?.seen.get(shown);
      if (removal?.discarded) return docs.hasUnreadDraftText(shown, seen);
      const doc = docs.textOf(key);
      return doc !== undefined && !docCovers(seen, docVersion(doc));
    });
  const removed = removedSince(docs, before);
  const removedHere = new Set(removed.map(([id]) => id));
  for (const [id, removal] of removed) if (unread(removal, under(id))) ids.add(id);
  for (const key of typed) {
    const block = blockOfText(key);
    for (const { id, removal, fork } of removalPath(docs, block))
      if ((!forkOnly || fork) && unread(removal, [block])) ids.add(id);
  }
  // An Undo can put a child back under a container and remove that container in the same edit.
  for (const id of moved)
    for (const ancestor of removedOnPath(docs, id))
      if (!removedHere.has(ancestor)) ids.add(ancestor);
  return ids.size > 0 ? restore(docs, ids) : [];
}

function keysUnder(docs: RoomDocs): (id: BlockId) => BlockId[] {
  const values = structureValues(docs);
  let view: StructureView | undefined;
  return (id) => {
    const node = values.value("node", id);
    if (typeof node === "string" && docs.shape.node(node)?.textblock) return [id];
    view ??= new StructureView(docs);
    return view.textKeysUnder(id);
  };
}

/**
 * The removed blocks on `id`'s path (itself and every block above it) that the editor can keep
 * on screen for its caret (design §1, "The caret rule"). Late typing can still answer
 * a removal that the editor does not keep.
 */
export function removedOnPath(
  docs: RoomDocs,
  id: BlockId,
  { keepForCaret = false } = {},
): BlockId[] {
  const path = removalPath(docs, id);
  if (keepForCaret && path.some(({ removal }) => removal.discarded || removal.keepCaret === false))
    return [];
  return path.map(({ id }) => id);
}

export function canRestoreDraftBlock(docs: RoomDocs, id: BlockId): boolean {
  const path = removalPath(docs, id);
  return path.length > 0 && path.every(({ fork }) => fork);
}

function removalPath(docs: RoomDocs, id: BlockId) {
  const { value, override, baseValue } = structureValues(docs);
  const out: { id: BlockId; removal: Removal; fork: boolean }[] = [];
  const seen = new Set<BlockId>();
  for (let at: unknown = id; typeof at === "string" && !seen.has(at); ) {
    seen.add(at);
    const own = override("order", at);
    const order = own === undefined ? baseValue("order", at) : own;
    if (!isOrderKey(order)) {
      const removal = removalOf(order);
      if (!removal) return [];
      out.push({ id: at, removal, fork: own !== undefined });
    }
    at = value("parent", at);
  }
  return out;
}

function removedSince(docs: RoomDocs, before: Frontiers): [BlockId, Removal][] {
  const { structure } = docs;
  if (structure.cmpFrontiers(before, structure.frontiers()) === 0) return [];
  const map = docs.draft ? overrideMap("order") : "order";
  const container = `cid:root-${map}:Map`;
  const { changes } = scoped(structure.frontiersToVV(before), (from) =>
    structure.exportJsonUpdates(from, undefined, false),
  );
  const ids = new Set<BlockId>();
  const changedGates = new Set<string>();
  const gates = `cid:root-${DISCARDED_MAP}:Map`;
  for (const change of changes)
    for (const { container: target, content } of change.ops) {
      if (!("key" in content)) continue;
      if (target === container && content.type === "insert") ids.add(content.key);
      if (target === gates) changedGates.add(content.key);
    }
  if (changedGates.size > 0) {
    const after = structure.frontiers();
    for (const [from, to] of [
      [before, after],
      [after, before],
    ]) {
      const diff = structure.diff(from, to, true).find(([id]) => id === gates)?.[1];
      if (diff?.type !== "map") continue;
      inMap(structure, map, (orders) => {
        for (const id of changedGates)
          for (const key of discardedChangeOf(diff.updated[id])?.orders ?? [])
            if (discardedOverrideOf(orders.get(key))?.discardedOverride === id) ids.add(key);
      });
    }
  }
  const { value, override } = structureValues(docs);
  return [...ids].flatMap((id): [BlockId, Removal][] => {
    const removal = removalOf(docs.draft ? override("order", id) : value("order", id));
    return removal ? [[id, removal]] : [];
  });
}
