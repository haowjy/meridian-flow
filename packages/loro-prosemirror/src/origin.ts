import {
  type BlockId,
  combineParagraphOrigins,
  type DocChange,
  emptyParagraphOf,
  mergeParagraphOrigin,
  type RoomDocs,
  readBlockOrigin,
  STRUCTURE_KEY,
  writeBlockOrigin,
} from "@meridian/document-model";
import type { Fragment, Node, Slice } from "prosemirror-model";
import type { EditorState, Transaction } from "prosemirror-state";

function hasInsertedText(fragment: Fragment): boolean {
  let found = false;
  fragment.descendants((node) => {
    if (found) return false;
    if (node.isText && (node.text?.length ?? 0) > 0) {
      found = true;
      return false;
    }
    return true;
  });
  return found;
}

function textblockEmptiness(doc: Node): Map<BlockId, boolean> {
  const out = new Map<BlockId, boolean>();
  doc.descendants((node) => {
    if (!node.isTextblock) return true;
    const id = node.attrs.id;
    if (typeof id === "string" && emptyParagraphOf(id) === undefined) {
      out.set(id, node.textContent.length === 0);
    }
    return false;
  });
  return out;
}

function insertedTextBlocks(tr: Transaction, newDoc: Node): Set<BlockId> {
  const out = new Set<BlockId>();
  const addTextblock = (node: Node) => {
    const id = node.attrs.id;
    if (
      node.isTextblock &&
      typeof id === "string" &&
      emptyParagraphOf(id) === undefined &&
      node.textContent.length > 0
    ) {
      out.add(id);
    }
  };

  tr.steps.forEach((step, i) => {
    const json = step.toJSON() as { stepType?: string };
    if (json.stepType !== "replace") return;
    const slice = (step as unknown as { slice?: Slice }).slice;
    if (!slice || !hasInsertedText(slice.content)) return;

    const rest = tr.mapping.slice(i + 1);
    tr.mapping.maps[i]?.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      if (newEnd <= newStart) return;
      const from = Math.max(0, Math.min(newDoc.content.size, rest.map(newStart, -1)));
      const to = Math.max(from, Math.min(newDoc.content.size, rest.map(newEnd, 1)));
      addTextblock(newDoc.resolve(from).parent);
      if (to > from) {
        newDoc.nodesBetween(from, to, (node) => {
          if (!node.isTextblock) return true;
          addTextblock(node);
          return false;
        });
      }
    });
  });

  return out;
}

function commitOriginChanges(
  docs: RoomDocs,
  structureBefore: ReturnType<RoomDocs["structure"]["frontiers"]>,
  origin: string,
  changes: DocChange[],
): void {
  docs.commit(docs.structure, { origin });
  const after = docs.structure.frontiers();
  const existing = changes.find((change) => change.key === STRUCTURE_KEY);
  if (existing) {
    existing.after = after;
  } else {
    changes.push({
      key: STRUCTURE_KEY,
      doc: docs.structure,
      before: structureBefore,
      after,
    });
  }
}

export function stampTypingOrigin(
  docs: RoomDocs,
  blockId: BlockId,
  content: Fragment,
  blockWasEmpty: boolean,
  isPaste: boolean,
  origin: string,
  changes: DocChange[],
): void {
  if (!hasInsertedText(content)) return;
  const prev = readBlockOrigin(docs, blockId);
  const next = mergeParagraphOrigin(prev, { kind: isPaste ? "pasted" : "typed" }, blockWasEmpty);
  if (next === undefined || next === prev) return;
  const structureBefore = docs.structure.frontiers();
  if (!writeBlockOrigin(docs, blockId, next)) return;
  commitOriginChanges(docs, structureBefore, origin, changes);
}

export function stampTransactionOrigins(
  docs: RoomDocs,
  oldState: EditorState,
  newState: EditorState,
  tr: Transaction,
  pieces: readonly (readonly [BlockId, BlockId])[],
  origin: string,
  changes: DocChange[],
): void {
  const inserted = insertedTextBlocks(tr, newState.doc);
  if (pieces.length === 0 && inserted.size === 0) return;

  const oldBlocks = textblockEmptiness(oldState.doc);
  const newBlocks = textblockEmptiness(newState.doc);
  const structureBefore = docs.structure.frontiers();
  let mutated = false;
  const splitTargets = new Set<BlockId>();

  const isDrop = tr.getMeta("uiEvent") === "drop";
  for (const [a, b] of pieces) {
    const aOld = oldBlocks.get(a);
    const bOld = oldBlocks.get(b);
    const aNew = newBlocks.has(a);
    const bNew = newBlocks.has(b);

    if (aOld !== undefined && bOld === undefined && bNew) {
      // Split: text moved from existing block `a` into brand-new block `b`.
      splitTargets.add(b);
      const next = combineParagraphOrigins(
        readBlockOrigin(docs, b),
        true,
        readBlockOrigin(docs, a),
        aOld,
      );
      if (next !== undefined && writeBlockOrigin(docs, b, next)) mutated = true;
    } else if (bOld !== undefined && aOld === undefined && aNew) {
      splitTargets.add(a);
      const next = combineParagraphOrigins(
        readBlockOrigin(docs, a),
        true,
        readBlockOrigin(docs, b),
        bOld,
      );
      if (next !== undefined && writeBlockOrigin(docs, a, next)) mutated = true;
    } else if (aOld !== undefined && bOld !== undefined && aNew !== bNew) {
      // Join: one block absorbed the other's text.
      const survivor = aNew ? a : b;
      const gone = aNew ? b : a;
      const survivorWasEmpty = aNew ? aOld : bOld;
      const goneWasEmpty = aNew ? bOld : aOld;
      const next = combineParagraphOrigins(
        readBlockOrigin(docs, survivor),
        survivorWasEmpty,
        readBlockOrigin(docs, gone),
        goneWasEmpty,
      );
      if (next !== undefined && writeBlockOrigin(docs, survivor, next)) mutated = true;
    } else if (isDrop && aOld !== undefined && bOld !== undefined && bNew) {
      const next = combineParagraphOrigins(
        readBlockOrigin(docs, b),
        bOld,
        readBlockOrigin(docs, a),
        aOld,
      );
      if (next !== undefined && writeBlockOrigin(docs, b, next)) mutated = true;
    }
  }

  const isPaste = Boolean(tr.getMeta("paste"));
  for (const id of inserted) {
    const oldEmpty = oldBlocks.get(id);
    const blockWasEmpty = oldEmpty !== undefined ? oldEmpty : !splitTargets.has(id);
    const prev = readBlockOrigin(docs, id);
    const next = mergeParagraphOrigin(prev, { kind: isPaste ? "pasted" : "typed" }, blockWasEmpty);
    if (next !== undefined && next !== prev && writeBlockOrigin(docs, id, next)) {
      mutated = true;
    }
  }

  if (mutated) {
    commitOriginChanges(docs, structureBefore, origin, changes);
  }
}
