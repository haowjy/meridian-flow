/**
 * Keeps block ids right from the transaction. Tiptap's `splitBlock` copies a block's attributes to
 * both halves and a paste brings the copied blocks' ids along, so after a local change a block can
 * have no id or share one. The block that was already there keeps the id: the one the old document's
 * block maps to. A split's first half is that block, except when Enter was pressed at the start and
 * left it empty, where the half that holds the text is.
 */

import { loroSyncKey, REMOTE_META } from "@meridian/loro-prosemirror";
import { hasBlockId, newBlockId } from "@meridian/prosemirror-schema";
import { Fragment, type Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { AddMarkStep, RemoveMarkStep, ReplaceStep } from "@tiptap/pm/transform";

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
 * Gives the blocks `transaction` leaves in the document their ids, by adding the attribute steps to
 * the transaction itself. A second transaction would reset the input rule it follows, and with it
 * Backspace's undo of that rule.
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
  for (const { node, pos } of newBlocks) {
    const id = node.attrs.id as string | null;
    const owner = id != null && (owners.get(id) === pos || (!owners.has(id) && !claimed.has(id)));
    if (owner) claimed.add(id as string);
    else transaction.setNodeAttribute(pos, "id", newBlockId());
  }
}

function mapFragmentIds(fragment: Fragment, claim: (id: unknown) => unknown): Fragment {
  const children: ProseMirrorNode[] = [];
  let changed = false;
  fragment.forEach((child) => {
    const content = child.isTextblock ? child.content : mapFragmentIds(child.content, claim);
    const id = hasBlockId(child) ? claim(child.attrs.id) : child.attrs.id;
    if (content !== child.content || id !== child.attrs.id) {
      changed = true;
      const attrs = hasBlockId(child) ? { ...child.attrs, id } : child.attrs;
      children.push(child.type.create(attrs, content, child.marks));
    } else {
      children.push(child);
    }
  });
  return changed ? Fragment.fromArray(children) : fragment;
}

/**
 * Assigns fresh block ids to pasted blocks before ProseMirror builds the paste transaction,
 * avoiding one AttrStep (and a full doc copy in `transaction.docs`) per pasted block.
 */
export function assignPastedBlockIds(slice: Slice, doc: ProseMirrorNode): Slice {
  const taken = new Set<string>();
  for (const { node } of blocksOf(doc)) {
    const id = node.attrs.id as string | null;
    if (id != null) taken.add(id);
  }
  const content = mapFragmentIds(slice.content, (raw) => {
    const id = typeof raw === "string" && !taken.has(raw) ? raw : newBlockId();
    taken.add(id);
    return id;
  });
  return content === slice.content ? slice : new Slice(content, slice.openStart, slice.openEnd);
}
