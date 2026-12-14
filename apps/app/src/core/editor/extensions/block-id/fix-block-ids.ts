/**
 * Keeps block ids right from the transaction. Tiptap's `splitBlock` copies a block's attributes to
 * both halves and a paste brings the copied blocks' ids along, so after a local change a block can
 * have no id or share one. The block that was already there keeps the id: the one the old document's
 * block maps to. A split's first half is that block, except when Enter was pressed at the start and
 * left it empty, where the half that holds the text is.
 */

import { loroSyncKey, REMOTE_META } from "@meridian/loro-prosemirror";
import { hasBlockId, newBlockId } from "@meridian/prosemirror-schema";
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import {
  AddMarkStep,
  type Mappable,
  RemoveMarkStep,
  ReplaceStep,
  Step,
  StepMap,
  StepResult,
} from "@tiptap/pm/transform";

const SET_BLOCK_IDS_STEP_ID = "setBlockIds";

type BlockIdRewrites = ReadonlyMap<number, string | null>;

type SetBlockIdsStepJSON = {
  stepType: typeof SET_BLOCK_IDS_STEP_ID;
  from: number;
  to: number;
  rewrites: Array<[number, string | null]>;
};

function blocksOf(doc: ProseMirrorNode): Array<{ node: ProseMirrorNode; pos: number }> {
  const out: Array<{ node: ProseMirrorNode; pos: number }> = [];
  doc.descendants((node, pos) => {
    if (hasBlockId(node)) out.push({ node, pos });
    return !node.isTextblock;
  });
  return out;
}

function keepsBlocks(transaction: Transaction): boolean {
  return transaction.steps.every((step, index) => {
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) return true;
    if (!(step instanceof ReplaceStep)) return false;
    const { from, to, slice } = step;
    const before = transaction.docs[index];
    return (
      slice.openStart === 0 &&
      slice.openEnd === 0 &&
      slice.content.childCount <= 1 &&
      (slice.content.firstChild?.isText ?? true) &&
      before.resolve(from).parent.isTextblock &&
      before.resolve(from).parent.attrs.id !== null &&
      before.resolve(from).sameParent(before.resolve(to))
    );
  });
}

function fromBinding(transaction: Transaction): boolean {
  return transaction.getMeta(loroSyncKey) === REMOTE_META;
}

/**
 * Gives the blocks `transaction` leaves in the document their ids, by adding one `SetBlockIdsStep`
 * to the transaction itself. A second transaction would reset the input rule it follows, and with
 * it Backspace's undo of that rule.
 */
export function fixBlockIds(transaction: Transaction, oldState: EditorState): void {
  if (!transaction.docChanged || fromBinding(transaction) || keepsBlocks(transaction)) return;

  const newBlocks = blocksOf(transaction.doc);
  const byPos = new Map<number, ProseMirrorNode>();
  for (const { node, pos } of newBlocks) byPos.set(pos, node);

  const owners = new Map<string, number>();
  for (const { node, pos } of blocksOf(oldState.doc)) {
    const id = node.attrs.id as string | null;
    if (id == null) continue;
    // Content inserted at the block's start goes before it (assoc 1). A block whose own tokens were
    // replaced (`setNodeMarkup`) reads as deleted, but a block with this id still stands at its start.
    const mapped = transaction.mapping.mapResult(pos, 1);
    const at = mapped.deleted ? transaction.mapping.map(pos, -1) : mapped.pos;
    if (byPos.get(at)?.attrs.id === id) owners.set(id, at);
  }

  for (const [id, pos] of owners) {
    const node = byPos.get(pos);
    const next = node ? byPos.get(pos + node.nodeSize) : undefined;
    if (
      node?.isTextblock &&
      node.content.size === 0 &&
      next?.attrs.id === id &&
      next.content.size > 0
    ) {
      owners.set(id, pos + node.nodeSize);
    }
  }

  const claimed = new Set<string>();
  const rewrites = new Map<number, string>();
  for (const { node, pos } of newBlocks) {
    const id = node.attrs.id as string | null;
    const owner = id != null && (owners.get(id) === pos || (!owners.has(id) && !claimed.has(id)));
    if (owner) claimed.add(id as string);
    else rewrites.set(pos, newBlockId());
  }
  if (rewrites.size === 0) return;
  // A ReplaceStep would collapse positions inside the span in `transaction.mapping`; a Step with
  // `StepMap.empty` rewrites all ids in one O(N) pass without shifting any position or selection.
  const storedMarks = transaction.storedMarks;
  transaction.step(new SetBlockIdsStep(rewrites));
  if (storedMarks !== null) transaction.setStoredMarks(storedMarks);
}

class SetBlockIdsStep extends Step {
  private readonly minPos: number;
  private readonly maxPos: number;

  constructor(private readonly rewrites: BlockIdRewrites) {
    super();
    let minPos = Number.POSITIVE_INFINITY;
    let maxPos = -1;
    for (const pos of rewrites.keys()) {
      if (pos < minPos) minPos = pos;
      if (pos > maxPos) maxPos = pos;
    }
    this.minPos = minPos;
    this.maxPos = maxPos;
  }

  apply(doc: ProseMirrorNode): StepResult {
    const children: ProseMirrorNode[] = [];
    let offset = 0;
    let changed = false;
    for (let i = 0; i < doc.childCount; i += 1) {
      const child = doc.child(i);
      const end = offset + child.nodeSize;
      if (end > this.minPos && offset <= this.maxPos) {
        const next = rewriteIds(child, offset, this.rewrites);
        if (next !== child) changed = true;
        children.push(next);
      } else {
        children.push(child);
      }
      offset = end;
    }
    if (!changed) return StepResult.ok(doc);
    return StepResult.ok(doc.copy(Fragment.fromArray(children)));
  }

  getMap(): StepMap {
    return StepMap.empty;
  }

  invert(doc: ProseMirrorNode): Step {
    const previous = new Map<number, string | null>();
    if (this.rewrites.size > 0 && this.minPos < doc.content.size) {
      doc.nodesBetween(this.minPos, Math.min(this.maxPos + 1, doc.content.size), (node, pos) => {
        if (this.rewrites.has(pos)) {
          const id = node.attrs.id;
          previous.set(pos, typeof id === "string" ? id : null);
        }
        return !node.isTextblock;
      });
    }
    for (const pos of this.rewrites.keys()) {
      if (!previous.has(pos)) previous.set(pos, null);
    }
    return new SetBlockIdsStep(previous);
  }

  map(mapping: Mappable): Step | null {
    const mapped = new Map<number, string | null>();
    for (const [pos, id] of this.rewrites) {
      const result = mapping.mapResult(pos, 1);
      if (result.deleted) continue;
      mapped.set(result.pos, id);
    }
    return mapped.size > 0 ? new SetBlockIdsStep(mapped) : null;
  }

  toJSON(): SetBlockIdsStepJSON {
    return {
      stepType: SET_BLOCK_IDS_STEP_ID,
      from: this.minPos,
      to: this.maxPos + 1,
      rewrites: [...this.rewrites],
    };
  }

  static fromJSON(_schema: Schema, json: Record<string, unknown>): SetBlockIdsStep {
    if (!Array.isArray(json.rewrites) || json.rewrites.length === 0) {
      throw new RangeError("Invalid input for SetBlockIdsStep.fromJSON");
    }
    const rewrites = new Map<number, string | null>();
    for (const entry of json.rewrites) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== "number" ||
        !Number.isInteger(entry[0]) ||
        entry[0] < 0 ||
        (entry[1] !== null && typeof entry[1] !== "string")
      ) {
        throw new RangeError("Invalid rewrite entry for SetBlockIdsStep.fromJSON");
      }
      const [pos, id] = entry as [number, string | null];
      rewrites.set(pos, id);
    }
    return new SetBlockIdsStep(rewrites);
  }
}

Step.jsonID(SET_BLOCK_IDS_STEP_ID, SetBlockIdsStep);

function rewriteIds(
  node: ProseMirrorNode,
  pos: number,
  rewrites: BlockIdRewrites,
): ProseMirrorNode {
  const nextId = rewrites.get(pos);
  let content = node.content;
  if (!node.isTextblock && node.childCount > 0) {
    const children: ProseMirrorNode[] = [];
    let childPos = pos + 1;
    let changed = false;
    for (let i = 0; i < node.childCount; i += 1) {
      const child = node.child(i);
      const nextChild = rewriteIds(child, childPos, rewrites);
      if (nextChild !== child) changed = true;
      children.push(nextChild);
      childPos += child.nodeSize;
    }
    if (changed) content = Fragment.fromArray(children);
  }
  if (nextId === undefined && content === node.content) return node;
  const attrs = nextId !== undefined ? { ...node.attrs, id: nextId } : node.attrs;
  return node.type.create(attrs, content, node.marks);
}
