import {
  type BlockId,
  blockOfText,
  type DocChange,
  type DocKey,
  emptyParagraphOf,
  isDerivedEmpty,
  type NodeRule,
  type RoomDocs,
  removedOnPath,
  replaceText,
  restore,
  STRUCTURE_KEY,
  type TurnAuthor,
} from "@meridian/document-model";
import type { Fragment, Node, Slice } from "prosemirror-model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import {
  blockOf,
  inlineOf,
  isCodeSchema,
  type ProseMirrorSince,
  readProseMirror,
  storedCodeBlockId,
  writeCodeBlock,
  writeProseMirror,
} from "./codec.js";
import { resolveCursor, type SelectionCursors, selectionCursors, textblockOf } from "./cursors.js";
import { UNTRACKED_ORIGIN, type UndoHistory } from "./history.js";
import { stampTransactionOrigins, stampTypingOrigin } from "./origin.js";
import { movedPieces } from "./pieces.js";
import { attachCompositionHold, listenToImports } from "./room-imports.js";

export const loroSyncKey = new PluginKey<LoroSyncState>("loro-sync");

export interface LoroSyncOptions {
  docs: RoomDocs;
  origin?: string;
  newBlockId: () => BlockId;
  onLocalWrite?: (changes: DocChange[]) => void;
  history?: UndoHistory;
}

export interface LoroSyncState {
  docs: RoomDocs;
  kept: ReadonlySet<BlockId>;
  /** Non-null iff the last transaction was a local write touching only `text:<blockId>` docs. */
  writtenTextBlocks: readonly BlockId[] | null;
}

export const REMOTE_META = "remote";
const KEPT_META = "loro-kept";
const AUTHORS_META = "loro-authors";
const STORED_META = "loro-stored";
const COMPOSITION_END_GRACE_MS = 50;
const NONE: ReadonlySet<BlockId> = new Set();
let nextPluginId = 0;

/**
 * The binding's ProseMirror plugin (design §6). The editor's state must start as the docs read
 * (`readProseMirror`); from then on, between transactions, the editor's document is the docs'
 * read plus the blocks it keeps (`LoroSyncState.kept`, read with `readProseMirror`'s `kept`), and
 * every read and write the binding makes passes them.
 *
 * Teardown order: destroy the `EditorView` before freeing its `RoomDocs`. Destroying the view
 * releases batches held for a composition into docs still alive; a batch held for docs already
 * freed is dropped.
 *
 * Local: a transaction that is one text replace inside one textblock (typing, Backspace, IME
 * commits) splices that block's text doc directly; any other change writes the document through
 * `writeDocument`, which pairs blocks by id and compares only the blocks the transaction made new
 * (ProseMirror shares every node a transaction left alone). Remote: a batch imported through
 * `importRemoteUpdate` re-reads only the docs it changed, keeps every other node as it is, and
 * replaces only the range that differs, with the selection carried as Loro cursors taken before
 * the import.
 *
 * The caret rule (design §1): when a peer's batch removes the block holding the selection's head,
 * or a block above it, the editor keeps every removed block on that path. A local transaction
 * with a step in a kept block restores them all before it writes; any other write leaves them
 * removed. The head leaving a kept block ends it, and the block goes from the screen. A press
 * removal does not keep a block under the head.
 *
 * The empty paragraph an empty container shows (`<container>/empty`) is a placeholder no block is
 * stored under (design §1). A local transaction that leaves a node with such an id anywhere but as
 * its parent's one empty paragraph (typing into it, Enter, a retype, an unwrap moving it out)
 * gives that node a fresh id in the same transaction, before the write; either order of this
 * filter and the editor's block-id fixer holds, since the fixer never gives a placeholder id. Typing
 * into the placeholder stays typing for the history (`typingOf`'s `stores`): the write stores the
 * paragraph, and the burst it starts is one Undo step.
 */
export function loroSyncPlugin(options: LoroSyncOptions): Plugin<LoroSyncState> {
  const { docs, history } = options;
  const tracked = options.origin ?? "editor";
  // ProseMirror numbers compositions from 1 per view; qualify with a plugin id so two views
  // sharing one UndoHistory never collide.
  const pluginId = ++nextPluginId;
  let activeComposition: string | null = null;
  let endedComposition: { id: string; at: number } | null = null;
  return new Plugin<LoroSyncState>({
    key: loroSyncKey,
    filterTransaction(tr) {
      if (tr.docChanged && tr.getMeta(loroSyncKey) !== REMOTE_META) {
        if (isCodeSchema(tr.doc.type.schema)) {
          const before = tr.before.firstChild as Node;
          const after = tr.doc.firstChild as Node;
          const id = storedCodeBlockId(before);
          if (after.attrs.id !== id) tr.setNodeAttribute(0, "id", id);
          if (id !== before.attrs.id) tr.setMeta(STORED_META, new Map([[before.attrs.id, id]]));
          if (after.attrs.language !== before.attrs.language)
            tr.setNodeAttribute(0, "language", before.attrs.language);
        } else storePlaceholders(tr, options.newBlockId);
      }
      return true;
    },
    state: {
      init: () => ({ docs, kept: NONE, writtenTextBlocks: null }),
      apply(tr, value, oldState, newState) {
        if (tr.getMeta(loroSyncKey) === REMOTE_META) {
          const kept = (tr.getMeta(KEPT_META) as ReadonlySet<BlockId> | undefined) ?? value.kept;
          return kept === value.kept && value.writtenTextBlocks === null
            ? value
            : { docs, kept, writtenTextBlocks: null };
        }
        let { kept } = value;
        let writtenTextBlocks: readonly BlockId[] | null = null;
        if (tr.docChanged) {
          let restoredCount = 0;
          if (kept.size > 0 && touchesKept(tr, kept)) {
            const restored = restore(docs, kept);
            restoredCount = restored.length;
            if (restored.length) options.onLocalWrite?.(restored);
            kept = NONE;
          }
          const recorded = tr.getMeta("addToHistory") !== false;
          const typing = typingOf(docs, oldState, newState, tr);
          const rawComposition = tr.getMeta("composition");
          let composition =
            typeof rawComposition === "number" && rawComposition > 0
              ? `${pluginId}:${rawComposition}`
              : null;
          if (composition !== null) {
            activeComposition = composition;
            endedComposition = null;
          } else if (endedComposition !== null) {
            // Catch a final typing mutation that arrives right after `compositionend` without
            // `composition` metadata (e.g. if no DOM records were pending at the end event).
            if (typing !== null && Date.now() - endedComposition.at < COMPOSITION_END_GRACE_MS) {
              composition = endedComposition.id;
            }
            endedComposition = null;
          }
          const code = isCodeSchema(newState.schema);
          const fast = typing && !typing.stores ? typing : null;
          const parent = tr.getMeta("appendedTransaction") as Transaction | undefined;
          const appended = Boolean(
            parent?.docChanged &&
              parent.getMeta("addToHistory") !== false &&
              parent.getMeta(loroSyncKey) !== REMOTE_META,
          );
          if (recorded)
            history?.beforeWrite(oldState, { joins: typing !== null, composition, appended });
          else history?.endStep();
          const origin = recorded ? tracked : UNTRACKED_ORIGIN;
          const pieces = fast || code ? [] : movedPieces(tr);
          const changes = fast
            ? writeTyping(docs, fast, origin)
            : code
              ? writeCodeBlock(
                  docs,
                  newState.doc.textContent,
                  newState.doc.firstChild?.attrs.language,
                  { origin },
                )
              : writeProseMirror(docs, newState.doc, {
                  origin,
                  previous: oldState.doc,
                  kept,
                  pieces,
                });
          if (!code) {
            if (fast) {
              stampTypingOrigin(
                docs,
                fast.id,
                fast.content,
                fast.wasEmpty,
                Boolean(tr.getMeta("paste")),
                origin,
                changes,
              );
            } else {
              stampTransactionOrigins(docs, oldState, newState, tr, pieces, origin, changes);
            }
          }
          // The code block is the file itself, not something typing adds or Undo removes.
          if (recorded)
            history?.record(code ? changes.filter(({ key }) => key !== STRUCTURE_KEY) : changes);
          if (changes.length > 0) options.onLocalWrite?.(changes);
          if (restoredCount === 0 && changes.length > 0) {
            const ids: BlockId[] = [];
            let textOnly = true;
            for (const { key } of changes) {
              if (key === STRUCTURE_KEY) {
                textOnly = false;
                break;
              }
              ids.push(blockOfText(key));
            }
            if (textOnly) writtenTextBlocks = ids;
          }
        }
        if (kept.size > 0) kept = holding(newState, kept);
        return kept === value.kept && writtenTextBlocks === value.writtenTextBlocks
          ? value
          : { docs, kept, writtenTextBlocks };
      },
    },
    appendTransaction(trs, oldState, newState) {
      if (trs.every((tr) => tr.getMeta(loroSyncKey) === REMOTE_META)) return null;
      const was = loroSyncKey.getState(oldState)?.kept ?? NONE;
      const kept = loroSyncKey.getState(newState)?.kept ?? NONE;
      if (kept.size >= was.size) return null;
      const since = { doc: newState.doc, changed: new Set<DocKey>([STRUCTURE_KEY]) };
      const tr = remoteTransaction(docs, newState, selectionCursors(docs, newState), since, kept);
      return tr?.setMeta(KEPT_META, kept) ?? null;
    },
    view(view) {
      const hold = attachCompositionHold(docs, view);
      const onCompositionStart = () => {
        endedComposition = null;
      };
      const onCompositionEnd = () => {
        if (activeComposition !== null) {
          endedComposition = { id: activeComposition, at: Date.now() };
          activeComposition = null;
        }
      };
      view.dom.addEventListener("compositionstart", onCompositionStart);
      view.dom.addEventListener("compositionend", onCompositionEnd);
      let cursors: SelectionCursors | null = null;
      let head: BlockId | null = null;
      const unlisten = listenToImports(docs, {
        before: () => {
          cursors = selectionCursors(docs, view.state);
          const { parent } = view.state.selection.$head;
          head = parent.isTextblock && typeof parent.attrs.id === "string" ? parent.attrs.id : null;
        },
        after: (changed, remote) => {
          const since = { doc: view.state.doc, changed };
          const was = loroSyncKey.getState(view.state)?.kept ?? NONE;
          let kept = was;
          if (!isCodeSchema(view.state.schema) && changed.has(STRUCTURE_KEY)) {
            const path = head === null ? [] : removedOnPath(docs, head, { keepForCaret: true });
            const now = remote ? path : path.filter((id) => was.has(id));
            if (now.length !== was.size || now.some((id) => !was.has(id)))
              kept = now.length > 0 ? new Set(now) : NONE;
          }
          const tr =
            remoteTransaction(docs, view.state, cursors, since, kept) ??
            (kept === was
              ? null
              : view.state.tr.setMeta(loroSyncKey, REMOTE_META).setMeta("addToHistory", false));
          cursors = null;
          if (tr && remote) tr.setMeta(AUTHORS_META, remote);
          if (tr) view.dispatch(tr.setMeta(KEPT_META, kept));
        },
      });
      return {
        update: () => hold.update(),
        destroy: () => {
          view.dom.removeEventListener("compositionstart", onCompositionStart);
          view.dom.removeEventListener("compositionend", onCompositionEnd);
          activeComposition = null;
          endedComposition = null;
          unlisten();
          hold.destroy();
        },
      };
    },
  });
}

export function remoteAuthors(tr: Transaction): ReadonlyMap<BlockId, TurnAuthor> | null {
  return (tr.getMeta(AUTHORS_META) as ReadonlyMap<BlockId, TurnAuthor> | undefined) ?? null;
}

function holding(state: EditorState, kept: ReadonlySet<BlockId>): ReadonlySet<BlockId> {
  const { $head } = state.selection;
  const path = new Set<unknown>();
  for (let depth = 1; depth <= $head.depth; depth++) path.add($head.node(depth).attrs.id);
  const still = [...kept].filter((id) => path.has(id));
  return still.length === kept.size ? kept : still.length > 0 ? new Set(still) : NONE;
}

function touchesKept(tr: Transaction, kept: ReadonlySet<BlockId>): boolean {
  return tr.steps.some((step, i) => {
    const range = rangeOf(step);
    if (!range) return false;
    let hit = false;
    tr.docs[i].descendants((node, pos) => {
      if (hit) return false;
      if (kept.has(node.attrs.id)) {
        hit = range.from < pos + node.nodeSize && range.to > pos;
        return false;
      }
      return !node.isTextblock;
    });
    return hit;
  });
}

function rangeOf(step: Transaction["steps"][number]): { from: number; to: number } | null {
  const { from, to, pos } = step.toJSON() as { from?: number; to?: number; pos?: number };
  if (from !== undefined && to !== undefined) return { from, to };
  return pos === undefined ? null : { from: pos, to: pos + 1 };
}

function storePlaceholders(tr: Transaction, newBlockId: () => BlockId): void {
  const stale = new Map<number, BlockId>();
  tr.steps.forEach((step, i) => {
    const range = rangeOf(step);
    if (!range) return;
    const after = tr.mapping.slice(i);
    const from = Math.max(0, after.map(range.from, -1) - 1);
    const to = Math.min(tr.doc.content.size, after.map(range.to, 1) + 1);
    tr.doc.nodesBetween(from, to, (node, pos, parent, index) => {
      const id = node.attrs.id;
      if (typeof id === "string" && emptyParagraphOf(id) !== undefined && parent) {
        const under = parent === tr.doc ? null : (parent.attrs.id as BlockId);
        if (!isDerivedEmpty(blockOf(node), under) || parent.canReplace(index, index + 1))
          stale.set(pos, id);
      }
      return !node.isTextblock;
    });
  });
  if (stale.size === 0) return;
  const stored = new Map<BlockId, BlockId>();
  for (const [pos, id] of stale) {
    const fresh = newBlockId();
    stored.set(id, fresh);
    tr.setNodeAttribute(pos, "id", fresh);
  }
  tr.setMeta(STORED_META, stored);
}

type Typing = {
  id: string;
  rule: NodeRule;
  from: number;
  to: number;
  content: Fragment;
  stores: boolean;
  wasEmpty: boolean;
};

function typingOf(
  docs: RoomDocs,
  oldState: EditorState,
  newState: EditorState,
  tr: Transaction,
): Typing | null {
  const stored = tr.getMeta(STORED_META) as ReadonlyMap<BlockId, BlockId> | undefined;
  if (tr.steps.length !== 1 + (stored?.size ?? 0)) return null;
  const step = tr.steps[0].toJSON() as { stepType?: string; from?: number; to?: number };
  if (step.stepType !== "replace" || step.from === undefined || step.to === undefined) return null;
  const slice = (tr.steps[0] as unknown as { slice: Slice }).slice;
  if (slice.openStart !== 0 || slice.openEnd !== 0) return null;
  const $from = oldState.doc.resolve(step.from);
  const $after = newState.doc.resolve(step.from);
  const block = $from.parent;
  const was = block.attrs.id;
  const rule = docs.shape.node(block.type.name);
  if (!block.isTextblock || !rule || typeof was !== "string") return null;
  const id = stored?.get(was) ?? was;
  if (stored && (stored.size !== 1 || id === was)) return null;
  if (
    step.to > $from.end() ||
    $after.parent.attrs.id !== id ||
    $after.parent.type !== block.type ||
    $after.depth !== $from.depth ||
    !sameAttrs($after.parent, block)
  )
    return null;
  const from = $from.parentOffset;
  return {
    id,
    rule,
    from,
    to: from + step.to - step.from,
    content: slice.content,
    stores: id !== was,
    wasEmpty: block.textContent.length === 0,
  };
}

function writeTyping(
  docs: RoomDocs,
  { id, rule, from, to, content }: Typing,
  origin: string,
): DocChange[] {
  const { key, doc, before } = docs.writableText(id);
  replaceText(doc, { rule, shape: docs.shape }, from, to, inlineOf(content));
  doc.commit({ origin });
  return [{ key, doc, before, after: doc.frontiers() }];
}

function sameAttrs(a: Node, b: Node): boolean {
  for (const key of Object.keys(a.attrs))
    if (key !== "id" && a.attrs[key] !== b.attrs[key]) return false;
  return true;
}

function remoteTransaction(
  docs: RoomDocs,
  state: EditorState,
  cursors: SelectionCursors | null,
  since: ProseMirrorSince,
  kept: ReadonlySet<BlockId>,
): Transaction | null {
  const next = readProseMirror(docs, state.schema, since, kept);
  const start = state.doc.content.findDiffStart(next.content);
  if (start === null) return null;
  const end = state.doc.content.findDiffEnd(next.content) as { a: number; b: number };
  let { a: endA, b: endB } = end;
  const overlap = start - Math.min(endA, endB);
  if (overlap > 0) {
    endA += overlap;
    endB += overlap;
  }
  let tr = state.tr.replace(start, endA, next.slice(start, endB));
  if (!tr.doc.eq(next)) tr = state.tr.replaceWith(0, state.doc.content.size, next.content);
  tr.setMeta(loroSyncKey, REMOTE_META).setMeta("addToHistory", false);
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return tr;
  const anchor = cursors?.anchor ? resolveCursor(docs, tr.doc, cursors.anchor) : null;
  const head = cursors?.head ? resolveCursor(docs, tr.doc, cursors.head) : null;
  if (anchor !== null && head !== null) {
    tr.setSelection(TextSelection.create(tr.doc, anchor, head));
    return tr;
  }
  const gone = cursors?.head ?? cursors?.anchor;
  const was = gone && textblockOf(state.doc, gone.block);
  if (gone && was && !textblockOf(tr.doc, gone.block)) {
    const at = tr.mapping.map(was.start - 1, -1);
    tr.setSelection(Selection.near(tr.doc.resolve(Math.min(at, tr.doc.content.size)), -1));
  }
  return tr;
}
