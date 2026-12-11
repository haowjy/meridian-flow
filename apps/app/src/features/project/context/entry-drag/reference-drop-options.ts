import type { AtReferenceCatalog } from "@/core/editor/extensions/at-reference";
import {
  documentReferenceNode,
  folderReferenceNode,
} from "@/core/editor/extensions/at-reference/document-link-insertion";
import type { ReferenceDropOptions } from "@/core/editor/extensions/reference-drop";

import { entryDragOf } from "./drag-session";

export function referenceDropOptions({
  catalog,
  labels,
}: {
  catalog: () => Pick<AtReferenceCatalog, "resolveReference" | "referenceNode"> | null;
  labels: { accept: string; unavailable: string; code: string };
}): ReferenceDropOptions {
  return {
    draggedEntries: (event) => entryDragOf(event)?.entries ?? null,
    content: (schema, entries) => {
      const host = catalog();
      if (!host) return null;
      const nodes = entries.map((entry) => {
        const row = host.resolveReference(entry.ref);
        if (row) return host.referenceNode(schema, row);
        if (entry.uri) {
          const label = entry.name || entry.uri.split("/").filter(Boolean).at(-1) || entry.uri;
          return entry.ref.kind === "folder"
            ? folderReferenceNode(schema, { folderId: entry.ref.id, uri: entry.uri, label })
            : documentReferenceNode(schema, { documentId: entry.ref.id, uri: entry.uri, label });
        }
        return null;
      });
      return nodes.every((node) => node !== null) ? nodes : null;
    },
    label: (kind) => labels[kind],
  };
}
