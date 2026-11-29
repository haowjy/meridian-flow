import type { RoomDocs } from "@meridian/document-model";
import { cursorAt, type DocCursor, loroSyncKey } from "@meridian/loro-prosemirror";
import type { Node } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";

export function docsOf(state: EditorState): RoomDocs | null {
  const docs = loroSyncKey.getState(state)?.docs;
  return docs && !docs.isFreed ? docs : null;
}

export function pointAt(docs: RoomDocs, doc: Node, pos: number): DocCursor | null {
  if (pos < 0 || pos > doc.content.size) return null;
  return cursorAt(docs, doc.resolve(pos));
}

export function findBlock(doc: Node, id: string): { node: Node; pos: number } | null {
  let found: { node: Node; pos: number } | null = null;
  doc.descendants((child, pos) => {
    if (found) return false;
    if (child.attrs.id === id) {
      found = { node: child, pos };
      return false;
    }
    return !child.isTextblock;
  });
  return found;
}
