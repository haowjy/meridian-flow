import { parseLinkRef, resolveDocumentHref, storedHref } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { readSegment } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { useEffect } from "react";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";

function defaultLabelFromHref(href: string): string | null {
  const resolved = resolveDocumentHref(href, null);
  if (!resolved) return null;
  const parsed = parseToolAddress(resolved.uri);
  const segment = (parsed?.path ?? resolved.uri).split("/").filter(Boolean).at(-1) ?? "";
  return segment ? readSegment(segment).name || segment : null;
}

/**
 * Respells `reference` atoms as their documents or folders are renamed or moved.
 * Missing references stay in the draft so the writer's text never disappears silently.
 */
export function useLiveReferences(editor: Editor | null, catalog: ReferenceBrowserCatalog | null) {
  useEffect(() => {
    if (!editor || !catalog) return;
    const knownLabels = new Map<string, string>();
    const sync = () => {
      if (editor.isDestroyed) return;
      const transaction = editor.state.tr;
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name !== "reference") return;
        if (node.attrs.uploadIntakeId) return;
        const rawRef = typeof node.attrs.ref === "string" ? node.attrs.ref : "";
        const parsedRef = parseLinkRef(rawRef);
        if (!parsedRef || parsedRef.kind === "ahead") return;
        const row = catalog.resolveReference(
          parsedRef.kind === "doc"
            ? { kind: "file", id: parsedRef.documentId }
            : { kind: "folder", id: parsedRef.folderId },
        );
        if (!row) return;
        const target = row.action.reference;
        const nextHref = storedHref({ kind: target.kind, uri: target.uri }, "");
        const currentHref = String(node.attrs.href ?? "");
        const currentLabel = String(node.attrs.label ?? "");
        const previousLabel = knownLabels.get(rawRef);
        knownLabels.set(rawRef, target.label);
        const matchesPrevious =
          previousLabel !== undefined
            ? currentLabel === previousLabel
            : nextHref !== currentHref && currentLabel === defaultLabelFromHref(currentHref);
        const nextLabel = !currentLabel || matchesPrevious ? target.label : currentLabel;
        if (nextHref === currentHref && nextLabel === currentLabel) return;
        transaction.setNodeMarkup(transaction.mapping.map(pos), undefined, {
          ...node.attrs,
          href: nextHref,
          label: nextLabel,
        });
      });
      if (!transaction.docChanged) return;
      editor.view.dispatch(transaction.setMeta("addToHistory", false));
    };
    let pending = false;
    let live = true;
    const schedule = () => {
      if (pending) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (live) sync();
      });
    };
    schedule();
    const stop = catalog.port.subscribe(schedule);
    editor.on("update", schedule);
    return () => {
      live = false;
      stop();
      editor.off("update", schedule);
    };
  }, [catalog, editor]);
}
