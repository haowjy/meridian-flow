import { inText, type RoomDocs, scoped, shownUnits, textUnits } from "@meridian/document-model";
import { Cursor, type LoroDoc } from "loro-crdt";
import type { Node, ResolvedPos } from "prosemirror-model";
import type { EditorState } from "prosemirror-state";

/**
 * A place in a textblock as a Loro cursor in the block's text doc, which survives anyone's edits.
 * The cursor is its encoded bytes, a plain value: Loro's `Cursor` is a WASM handle, made and freed
 * around each use.
 */
export interface DocCursor {
  block: string;
  cursor: Uint8Array;
  /** The cursor holds the unit before a caret, which is one past it. */
  after: boolean;
}

export type EncodedPoint = { block: string; cursor: string; after: boolean };

export function encodePoint(point: DocCursor): EncodedPoint {
  let binary = "";
  for (const byte of point.cursor) binary += String.fromCharCode(byte);
  return { block: point.block, cursor: btoa(binary), after: point.after };
}

export function decodePoint(value: unknown): DocCursor | null {
  if (typeof value !== "object" || value === null) return null;
  const { block, cursor, after } = value as Record<string, unknown>;
  if (typeof block !== "string" || typeof cursor !== "string") return null;
  try {
    return {
      block,
      cursor: Uint8Array.from(atob(cursor), (c) => c.charCodeAt(0)),
      after: after === true,
    };
  } catch {
    return null;
  }
}

export interface SelectionCursors {
  anchor: DocCursor | null;
  head: DocCursor | null;
}

export function cursorAt(docs: RoomDocs, $pos: ResolvedPos): DocCursor | null {
  const block = $pos.parent;
  const id = block.attrs.id;
  if (!block.isTextblock || typeof id !== "string") return null;
  const doc = docs.textOf(id);
  const rule = docs.shape.node(block.type.name);
  if (!doc || !rule) return null;
  const units = shownUnits(doc, rule, docs.shape);
  const offset = $pos.parentOffset;
  let at = offset > 0 ? offset - 1 : offset;
  if (isLowSurrogate(units[at]?.ch) && isHighSurrogate(units[at - 1]?.ch)) at--;
  const unit = units[at];
  const cursor = inText(doc, (text) => {
    const made = text.getCursor(unit ? unit.pos : 0);
    return made && scoped(made, (each) => each.encode());
  });
  return cursor ? { block: id, cursor, after: offset > 0 && unit !== undefined } : null;
}

export function cursorInText(doc: LoroDoc, block: string, offset: number): DocCursor | null {
  let after = false;
  const cursor = inText(doc, (text) => {
    const raw = text.toString();
    const clamped = Math.min(offset, raw.length);
    let at = clamped > 0 ? clamped - 1 : 0;
    if (at > 0 && isLowSurrogate(raw[at]) && isHighSurrogate(raw[at - 1])) at--;
    after = clamped > 0;
    const made = text.getCursor(at);
    return made && scoped(made, (each) => each.encode());
  });
  return cursor ? { block, cursor, after } : null;
}

export function selectionCursors(docs: RoomDocs, state: EditorState): SelectionCursors {
  const { selection } = state;
  return { anchor: cursorAt(docs, selection.$anchor), head: cursorAt(docs, selection.$head) };
}

export function textblockOf(doc: Node, id: string): { node: Node; start: number } | null {
  let found: { node: Node; start: number } | null = null;
  doc.descendants((child, pos) => {
    if (found) return false;
    if (child.isTextblock && child.attrs.id === id) {
      found = { node: child, start: pos + 1 };
      return false;
    }
    return !child.isTextblock;
  });
  return found;
}

/**
 * The editor position a cursor stands at now, if its block still shows. A cursor whose held unit
 * was deleted stands where the unit was, so the caret that followed the unit is there too.
 */
export function resolveCursor(docs: RoomDocs, doc: Node, at: DocCursor): number | null {
  const text = docs.textOf(at.block);
  const found = text && textblockOf(doc, at.block);
  const rule = found && docs.shape.node(found.node.type.name);
  if (!text || !found || !rule) return null;
  const position = scoped(Cursor.decode(at.cursor), (cursor) => text.getCursorPos(cursor));
  if (!position) return null;
  const held = at.after && position.update === undefined;
  position.update?.free();
  const units = textUnits(text, rule, docs.shape);
  let shown = 0;
  let anchored = 0;
  for (const [index, unit] of units.entries()) {
    if (unit.pos >= position.offset) {
      anchored = isHighSurrogate(unit.ch) && isLowSurrogate(units[index + 1]?.ch) ? 2 : 1;
      break;
    }
    if (!unit.hidden) shown++;
  }
  return found.start + Math.min(shown + (held ? anchored : 0), found.node.content.size);
}

const isHighSurrogate = (ch: string | undefined) =>
  ch !== undefined && ch >= "\ud800" && ch <= "\udbff";
const isLowSurrogate = (ch: string | undefined) =>
  ch !== undefined && ch >= "\udc00" && ch <= "\udfff";
