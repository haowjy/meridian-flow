import { parseLinkRef } from "@meridian/contracts";
import type { Editor } from "@tiptap/core";
import { useEffect } from "react";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";

/**
 * Updates `reference` pill labels when their documents or folders are renamed
 * (only when the label still matches the previous default name). Server admission
 * re-addresses references by ID, so `href` is never rewritten here.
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
        const currentLabel = String(node.attrs.label ?? "");
        const previousLabel = knownLabels.get(rawRef);
        knownLabels.set(rawRef, target.label);
        const matchesPrevious = previousLabel !== undefined && currentLabel === previousLabel;
        const nextLabel = !currentLabel || matchesPrevious ? target.label : currentLabel;
        if (nextLabel === currentLabel) return;
        transaction.setNodeMarkup(transaction.mapping.map(pos), undefined, {
          ...node.attrs,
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
