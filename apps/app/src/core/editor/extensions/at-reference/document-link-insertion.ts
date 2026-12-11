import {
  aheadAddress,
  documentRef,
  type FolderId,
  folderRef,
  type LinkRef,
  mintAheadRef,
  storedHref,
} from "@meridian/contracts";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { insertTrailingSpaceIfNeeded } from "../../links/link-commands";

export type DocumentLinkRange = { from: number; to: number };

export function documentReferenceNode(
  schema: Schema,
  document: { label: string; documentId: string; uri: string },
): PMNode | null {
  return referenceLinkNode(schema, {
    label: document.label,
    ref: documentRef(document.documentId),
    href: storedHref({ kind: "document", uri: document.uri }, ""),
  });
}

export function folderReferenceNode(
  schema: Schema,
  folder: { label: string; folderId: FolderId; uri: string },
): PMNode | null {
  return referenceLinkNode(schema, {
    label: folder.label,
    ref: folderRef(folder.folderId),
    href: storedHref({ kind: "folder", uri: folder.uri }, ""),
  });
}

export function insertLinkAhead(
  editor: Editor,
  range: DocumentLinkRange,
  row: { label: string; uri: string },
): boolean {
  const address = aheadAddress(row.uri, "link");
  if (!address) return false;
  const node = referenceLinkNode(editor.schema, {
    label: row.label,
    ref: mintAheadRef(),
    href: storedHref({ kind: "document", uri: address }, ""),
  });
  return node ? insertDocumentLink(editor, range, node) : false;
}

function referenceLinkNode(
  schema: Schema,
  link: { label: string; ref: LinkRef; href: string },
): PMNode | null {
  const refType = schema.nodes.reference;
  if (!refType || !link.label) return null;
  return refType.create({ href: link.href, title: null, ref: link.ref, label: link.label });
}

export function insertDocumentLink(
  editor: Editor,
  range: DocumentLinkRange,
  link: PMNode,
): boolean {
  if (!editor.isEditable) return false;
  const { state } = editor;
  const linkType = state.schema.marks.link;
  const plainMarks = (state.storedMarks ?? state.doc.resolve(range.from).marks()).filter(
    (mark) => mark.type !== linkType,
  );
  const inserted = link.type.name === "reference" ? link.mark(plainMarks) : link;
  const tr = state.tr.replaceWith(range.from, range.to, inserted);
  insertTrailingSpaceIfNeeded(tr, range.from + inserted.nodeSize, plainMarks);
  editor.view.dispatch(tr);
  editor.commands.focus();
  return true;
}
